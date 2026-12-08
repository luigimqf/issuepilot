// Limpeza dos testes que tocam a base de conhecimento: roda durante e no fim de `pnpm test`
// (scripts/dev/test-with-cleanup.ts) e do Playwright (globalSetup).
//
// O banco local é o mesmo do docker compose. A varredura `knowledge.ingestion.sweep` do worker do compose
// (modo real, com a chave da Claude API) reenfileira toda versão indexada há mais de 15 minutos
// (`KNOWLEDGE_SUGGEST_STALE_MS`) sem sugestão de regras, de qualquer tenant: sem esta limpeza, os documentos
// deixados pelos testes viram chamadas reais de IA.
//
// Durante a execução, a cada minuto, as versões indexadas há mais de 2 minutos dos tenants criados nela são
// marcadas como já sugeridas: bem antes do prazo da varredura, e sem tocar as versões que um teste ainda está
// usando (os testes de sugestão rodam em segundos). No fim, todas as versões desses tenants são marcadas, e
// as que ficaram na fila ou em andamento são encerradas como falha. Tenants que já existiam (os reais) não
// são tocados. Sem `DATABASE_ADMIN_URL` (a conexão que atravessa o RLS), nada é feito.
import postgres from "postgres";

type Teardown = () => Promise<void>;

/** Intervalo da marcação durante a execução. */
const TICK_MS = 60_000;
/** Idade mínima da versão indexada para a marcação durante a execução. */
const MIN_AGE = "2 minutes";

/** `adminUrl`: só o script de `pnpm test` passa; o Playwright chama com a própria configuração. */
export default async function retireTestKnowledge(adminUrl?: unknown): Promise<Teardown> {
  const url = typeof adminUrl === "string" ? adminUrl : process.env.DATABASE_ADMIN_URL;
  if (!url) return async () => {};

  const connect = () => postgres(url, { max: 1, onnotice: () => {} });
  let sql = connect();
  // Relógio do banco: é ele que grava `tenants.created_at`.
  const [{ started }] = await sql<Array<{ started: Date }>>`select now() as started`;
  await sql.end();

  const markSuggested = (db: postgres.Sql, minAge: string | null) => db`
    update knowledge_document_versions v
    set rules_suggested_at = now()
    from tenants t
    where t.id = v.tenant_id
      and t.created_at >= ${started}
      and v.rules_suggested_at is null
      ${minAge === null ? db`` : db`and v.ingestion_status = 'indexed' and v.updated_at < now() - ${minAge}::interval`}`;

  let running: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    running = (async () => {
      const db = connect();
      try {
        await markSuggested(db, MIN_AGE);
      } catch {
        // Banco fora por um instante: a próxima rodada (ou a do fim) marca.
        process.stderr.write("retire-test-knowledge: falha na marcação periódica\n");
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
    sql = connect();
    try {
      await markSuggested(sql, null);
      // Versões que ficaram na fila ou em andamento (sem arquivo no storage do compose): a varredura as
      // reenfileiraria para ingestão. Não há custo de IA, mas o worker tentaria três vezes cada uma.
      await sql`
        update knowledge_document_versions v
        set ingestion_status = 'failed', ingestion_error = ${INGESTION_ERROR_MESSAGES.failed}
        from tenants t
        where t.id = v.tenant_id
          and t.created_at >= ${started}
          and v.ingestion_status in ('pending', 'processing')`;
    } finally {
      await sql.end();
    }
  };
}
