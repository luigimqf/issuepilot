// Limpeza do que os testes deixam para as varreduras de IA do worker: roda durante e no fim de `pnpm test`
// (scripts/dev/test-with-cleanup.ts) e do Playwright (globalSetup).
//
// O banco local é o mesmo do docker compose, e o worker do compose roda em modo real (chave da Claude API).
// Duas varreduras dele olham todos os tenants e transformariam dados de teste em chamadas reais de IA:
// - `knowledge.ingestion.sweep` (feature 006) reenfileira toda versão indexada há mais de 15 minutos
//   (`KNOWLEDGE_SUGGEST_STALE_MS`) sem sugestão de regras (2026-12-08: 112 chamadas);
// - `rules.consistency.sweep` (feature 005, diária) reenfileira toda regra ativa com a consistência da
//   versão atual pendente. Os testes usam fila simulada, então as regras deles nunca são conferidas
//   (2026-12-08: 1.036 chamadas, quando a varredura das 04:30 rodou atrasada).
//
// Tarefas (feature 009): não há custo de IA, mas dois jobs do worker do compose olham todos os tenants
// (`issues.sync.sweep` e `issues.spec_generating.timeout`) e levariam ao Jira real, com o token fake dos
// testes, as tarefas que os testes deixam com a sincronização `pending`. Elas são marcadas `synced` (durante
// a execução, só as sem mudança há mais de 2 minutos; no fim, todas). No fim, as integrações desses tenants
// ficam `disconnected` (só na limpeza completa): uma tarefa de teste esquecida em `spec_generating` ainda sofre o
// timeout de 2 h, mas a sincronização dela termina na hora, sem chamar o Jira; e os jobs diários dos webhooks
// do Jira (`refresh` e `reconcile`) deixam de passar pelas integrações de teste.
//
// Regras: as ativas dos tenants da execução passam a contar como conferidas na versão atual (durante a
// execução, só as sem mudança há mais de 2 minutos; no fim, todas).
//
// Documentos: durante a execução, a cada minuto, as versões indexadas há mais de 2 minutos dos tenants
// criados nela são marcadas como já sugeridas: bem antes do prazo da varredura, e sem tocar as versões que um teste ainda está
// usando (os testes de sugestão rodam em segundos). No fim, todas as versões desses tenants são marcadas, e
// as que ficaram na fila ou em andamento são encerradas como falha. Tenants que já existiam (os reais) não
// são tocados. Sem `DATABASE_ADMIN_URL` (a conexão que atravessa o RLS), nada é feito.
//
// Duas execuções ao mesmo tempo (`pnpm test` e o e2e): os tenants são reconhecidos pela data de criação, então
// a janela de uma cobre os tenants da outra. Cada execução segura uma trava consultiva do Postgres com o
// horário em que começou. No fim, a que termina primeiro só faz a limpeza completa nos tenants criados antes
// de a outra começar; nos demais, repete a marcação periódica (só o que tem mais de 2 minutos), e o resto
// fica para a limpeza final da execução que ainda está rodando, cuja janela os cobre.
import postgres from "postgres";

type Teardown = () => Promise<void>;

/** Intervalo da marcação durante a execução. */
const TICK_MS = 60_000;
/** Idade mínima (versão indexada, regra sem mudança) para a marcação durante a execução. */
const MIN_AGE = "2 minutes";
/** Primeira chave da trava consultiva das execuções de teste; a segunda é o início da execução (epoch, s). */
const RUN_LOCK_CLASS = 60_061_208;

/** Tenants criados de `from` em diante e, com `before`, antes dele. */
interface Window {
  from: Date;
  before?: Date;
  /** Só o que tem mais que isso (o de um teste em andamento fica); nulo = tudo. */
  minAge: string | null;
}

/** `adminUrl`: só o script de `pnpm test` passa; o Playwright chama com a própria configuração. */
export default async function retireTestAiWork(adminUrl?: unknown): Promise<Teardown> {
  const url = typeof adminUrl === "string" ? adminUrl : process.env.DATABASE_ADMIN_URL;
  if (!url) return async () => {};

  const connect = () => postgres(url, { max: 1, onnotice: () => {} });
  // Conexão da trava: fica aberta até o fim da execução (a trava é da sessão).
  const lock = postgres(url, { max: 1, onnotice: () => {}, max_lifetime: null, idle_timeout: 0 });
  // Relógio do banco: é ele que grava `tenants.created_at`.
  const [{ started, epoch }] = await lock<Array<{ started: Date; epoch: number }>>`
    select now() as started, floor(extract(epoch from now()))::int as epoch`;
  await lock`select pg_advisory_lock_shared(${RUN_LOCK_CLASS}::int, ${epoch}::int)`;

  /** Início da execução mais antiga que ainda está rodando além desta, ou nulo. */
  const earliestOtherRun = async (): Promise<Date | null> => {
    const [row] = await lock<Array<{ earliest: Date | null }>>`
      select to_timestamp(min(l.objid)) as earliest
      from pg_locks l
      join pg_database d on d.oid = l.database and d.datname = current_database()
      where l.locktype = 'advisory' and l.classid = ${RUN_LOCK_CLASS} and l.objsubid = 2
        and l.pid <> pg_backend_pid()`;
    return row?.earliest ?? null;
  };

  const inWindow = (db: postgres.Sql, w: Window) => db`
    t.created_at >= ${w.from} ${w.before ? db`and t.created_at < ${w.before}` : db``}`;

  const markSuggested = (db: postgres.Sql, w: Window) => db`
    update knowledge_document_versions v
    set rules_suggested_at = now()
    from tenants t
    where t.id = v.tenant_id
      and ${inWindow(db, w)}
      and v.rules_suggested_at is null
      ${w.minAge === null ? db`` : db`and v.ingestion_status = 'indexed' and v.updated_at < now() - ${w.minAge}::interval`}`;

  const markRulesChecked = (db: postgres.Sql, w: Window) => db`
    update rules r
    set consistency_checked_version = r.current_version
    from tenants t
    where t.id = r.tenant_id
      and ${inWindow(db, w)}
      and r.status = 'active'
      and (r.consistency_checked_version is null or r.consistency_checked_version < r.current_version)
      ${w.minAge === null ? db`` : db`and r.updated_at < now() - ${w.minAge}::interval`}`;

  // Tarefas com a sincronização pendente: a varredura do worker do compose as mandaria ao Jira real.
  const markIssuesSynced = (db: postgres.Sql, w: Window) => db`
    update issues i
    set external_sync_status = 'synced', external_sync_error = null
    from tenants t
    where t.id = i.tenant_id
      and ${inWindow(db, w)}
      and i.external_sync_status = 'pending'
      ${w.minAge === null ? db`` : db`and i.updated_at < now() - ${w.minAge}::interval`}`;

  // Integrações de teste (token fake): desconectadas, nenhum job do worker do compose as leva ao fornecedor.
  const disconnectIntegrations = (db: postgres.Sql, w: Window) => db`
    update integrations i
    set status = 'disconnected', encrypted_credentials = null, webhook_external_ids = '{}',
      webhook_jql = null, webhook_expires_at = null
    from tenants t
    where t.id = i.tenant_id
      and ${inWindow(db, w)}
      and i.status <> 'disconnected'`;

  // Versões que ficaram na fila ou em andamento (sem arquivo no storage do compose): a varredura as
  // reenfileiraria para ingestão. Não há custo de IA, mas o worker tentaria três vezes cada uma.
  const failUnfinished = (db: postgres.Sql, w: Window, message: string) => db`
    update knowledge_document_versions v
    set ingestion_status = 'failed', ingestion_error = ${message}
    from tenants t
    where t.id = v.tenant_id
      and ${inWindow(db, w)}
      and v.ingestion_status in ('pending', 'processing')
      ${w.minAge === null ? db`` : db`and v.updated_at < now() - ${w.minAge}::interval`}`;

  let running: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    running = (async () => {
      const db = connect();
      try {
        const window = { from: started, minAge: MIN_AGE };
        await markSuggested(db, window);
        await markRulesChecked(db, window);
        await markIssuesSynced(db, window);
      } catch {
        // Banco fora por um instante: a próxima rodada (ou a do fim) marca.
        process.stderr.write("retire-test-ai-work: falha na marcação periódica\n");
      } finally {
        await db.end();
      }
    })();
  }, TICK_MS);
  timer.unref();

  return async () => {
    clearInterval(timer);
    await running;
    // Importado só aqui: no início de `pnpm test` o pacote ainda pode não estar compilado (o Turborepo
    // compila durante a execução).
    const { INGESTION_ERROR_MESSAGES } = await import("@issue-pilot/domain");
    const sql = connect();
    try {
      // Com outra execução rodando, os tenants criados depois que ela começou podem ser dela: neles só entra
      // o que tem mais de 2 minutos, e o resto fica para a limpeza final dela.
      const other = await earliestOtherRun().catch(() => null);
      const windows: Window[] =
        other === null
          ? [{ from: started, minAge: null }]
          : [
              ...(other > started ? [{ from: started, before: other, minAge: null }] : []),
              { from: other > started ? other : started, minAge: MIN_AGE },
            ];
      for (const window of windows) {
        await markSuggested(sql, window);
        await markRulesChecked(sql, window);
        await markIssuesSynced(sql, window);
        // Só na limpeza completa: com outra execução rodando, os tenants dela ainda usam as integrações.
        if (window.minAge === null) await disconnectIntegrations(sql, window);
        await failUnfinished(sql, window, INGESTION_ERROR_MESSAGES.failed);
      }
    } finally {
      await sql.end();
      // Fecha a sessão e, com ela, solta a trava.
      await lock.end();
    }
  };
}
