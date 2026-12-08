// Limpeza dos testes que tocam a base de conhecimento: roda no fim de `pnpm test`
// (scripts/dev/test-with-cleanup.ts) e no fim do Playwright (globalSetup).
//
// O banco local é o mesmo do docker compose. A varredura `knowledge.ingestion.sweep` do worker do compose
// (modo real, com a chave da Claude API) reenfileira toda versão indexada sem sugestão de regras, de
// qualquer tenant: sem esta limpeza, os documentos deixados pelos testes viram chamadas reais de IA.
//
// No fim da execução, as versões dos tenants criados durante ela são marcadas como já sugeridas, e as que
// ficaram na fila ou em andamento são encerradas como falha. Tenants
// que já existiam (os reais) não são tocados. Sem `DATABASE_ADMIN_URL` (a conexão que atravessa o RLS),
// nada é feito.
import postgres from "postgres";

type Teardown = () => Promise<void>;

/** `adminUrl`: só o script de `pnpm test` passa; o Playwright chama com a própria configuração. */
export default async function retireTestKnowledge(adminUrl?: unknown): Promise<Teardown> {
  const url = typeof adminUrl === "string" ? adminUrl : process.env.DATABASE_ADMIN_URL;
  if (!url) return async () => {};

  const connect = () => postgres(url, { max: 1, onnotice: () => {} });
  let sql = connect();
  // Relógio do banco: é ele que grava `tenants.created_at`.
  const [{ started }] = await sql<Array<{ started: Date }>>`select now() as started`;
  await sql.end();

  return async () => {
    sql = connect();
    try {
      await sql`
        update knowledge_document_versions v
        set rules_suggested_at = now()
        from tenants t
        where t.id = v.tenant_id
          and t.created_at >= ${started}
          and v.rules_suggested_at is null`;
      // Versões que ficaram na fila ou em andamento (sem arquivo no storage do compose): a varredura as
      // reenfileiraria para ingestão. Não há custo de IA, mas o worker tentaria três vezes cada uma.
      await sql`
        update knowledge_document_versions v
        set ingestion_status = 'failed', ingestion_error = 'Encerrada no fim dos testes.'
        from tenants t
        where t.id = v.tenant_id
          and t.created_at >= ${started}
          and v.ingestion_status in ('pending', 'processing')`;
    } finally {
      await sql.end();
    }
  };
}
