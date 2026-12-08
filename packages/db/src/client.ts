import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index.js";

export type Database = PostgresJsDatabase<typeof schema>;

/** Transação aberta por `withTenant`/`withPlatform`. Apps só a repassam às funções deste pacote. */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface TenantLookup {
  tenantId: string;
  status: "active" | "suspended";
}

export interface LoginUserLookup {
  userId: string;
  status: "active" | "deactivated";
}

export interface IntegrationRef {
  tenantId: string;
  integrationId: string;
}

export interface KnowledgeSweepOptions {
  /** Versões `pending` paradas desde antes deste instante. */
  pendingBefore: Date;
  /** Versões `processing` paradas desde antes deste instante. */
  processingBefore: Date;
  /** Versões indexadas sem sugestão de regras desde antes deste instante. */
  suggestBefore: Date;
  /** Tipos de documento de que a IA sugere regras. */
  suggestionDocTypes: readonly string[];
}

export interface KnowledgeSweepEntry {
  tenantId: string;
  documentId: string;
  versionId: string;
  kind: "ingest" | "suggest";
}

export interface DbClient {
  /**
   * Conexão crua, sem tenant: o RLS não devolve nenhuma linha de negócio por ela.
   * Use só para checagens de infraestrutura; dados de negócio passam por `withTenant`.
   */
  db: Database;
  /** Única porta para dados de negócio: transação com `app.tenant_id` definido (RLS). */
  withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Transação como `platform_admin` (só a tabela `tenants`). Use só com o token de plataforma válido. */
  withPlatform<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Login: tenant da organização WorkOS (função SECURITY DEFINER, devolve o mínimo). */
  resolveTenantByWorkosOrg(workosOrganizationId: string): Promise<TenantLookup | null>;
  /** Login: usuário do tenant pelo id do WorkOS (função SECURITY DEFINER, devolve o mínimo). */
  findUserForLogin(tenantId: string, workosUserId: string): Promise<LoginUserLookup | null>;
  /** Worker: integrações do Jira cujo webhook vence até `before` (função SECURITY DEFINER, devolve o mínimo). */
  listJiraWebhooksDueForRefresh(before: Date): Promise<IntegrationRef[]>;
  /** Webhook do GitHub: tenant e integração não desconectada da instalação (função SECURITY DEFINER). */
  findGithubInstallation(installationId: string): Promise<IntegrationRef | null>;
  /** Worker: integrações do Jira conectadas, para a reconciliação do webhook (função SECURITY DEFINER). */
  listConnectedJiraIntegrations(): Promise<IntegrationRef[]>;
  /**
   * Worker: tenants com regra ativa cuja versão atual falta conferir na consistência e ainda não chegou ao
   * teto de respostas inutilizáveis do modelo (função SECURITY DEFINER).
   */
  listTenantsWithPendingRuleConsistency(maxFailures: number): Promise<string[]>;
  /**
   * Worker: versões de documentos não arquivados com a ingestão parada (`pending` ou `processing` além do
   * prazo) e versões indexadas que, além do prazo, ainda não passaram pela sugestão de regras (função
   * SECURITY DEFINER, devolve só os ids).
   */
  listKnowledgeVersionsToSweep(options: KnowledgeSweepOptions): Promise<KnowledgeSweepEntry[]>;
  close(): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertTenantId(tenantId: string): void {
  if (!UUID.test(tenantId)) throw new Error("tenant_id inválido: esperado um uuid.");
}

async function setTenant(tx: Tx, tenantId: string): Promise<void> {
  assertTenantId(tenantId);
  await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
}

/**
 * Dentro de uma transação de `withPlatform`, volta ao papel da aplicação e define o tenant.
 * Usado pelo provisionamento: cria o tenant como platform_admin e semeia os dados dele na mesma transação.
 */
export async function enterTenant(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`set local role none`);
  await setTenant(tx, tenantId);
}

/**
 * Cria a conexão com o banco. Apps nunca importam o Drizzle direto: usam o que este pacote exporta.
 * A conexão deve usar o papel `app_user` (DATABASE_URL), sem BYPASSRLS.
 */
export function createDbClient(url: string, options: { max?: number } = {}): DbClient {
  const client = postgres(url, { max: options.max ?? 10, onnotice: () => {} });
  const db = drizzle(client, { schema });

  return {
    db,
    withTenant: async (tenantId, fn) => {
      assertTenantId(tenantId);
      return db.transaction(async (tx) => {
        await setTenant(tx, tenantId);
        return fn(tx);
      });
    },
    withPlatform: (fn) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role platform_admin`);
        return fn(tx);
      }),
    resolveTenantByWorkosOrg: async (workosOrganizationId) => {
      const [row] = await client<{ tenant_id: string; status: TenantLookup["status"] }[]>`
        select tenant_id::text, status from resolve_tenant_by_workos_org(${workosOrganizationId})`;
      return row ? { tenantId: row.tenant_id, status: row.status } : null;
    },
    findUserForLogin: async (tenantId, workosUserId) => {
      assertTenantId(tenantId);
      const [row] = await client<{ user_id: string; status: LoginUserLookup["status"] }[]>`
        select user_id::text, status from find_user_for_login(${tenantId}, ${workosUserId})`;
      return row ? { userId: row.user_id, status: row.status } : null;
    },
    listJiraWebhooksDueForRefresh: async (before) => {
      const rows = await client<{ tenant_id: string; integration_id: string }[]>`
        select tenant_id::text, integration_id::text from jira_webhooks_due_for_refresh(${before.toISOString()})`;
      return rows.map((r) => ({ tenantId: r.tenant_id, integrationId: r.integration_id }));
    },
    findGithubInstallation: async (installationId) => {
      const [row] = await client<{ tenant_id: string; integration_id: string }[]>`
        select tenant_id::text, integration_id::text from integration_by_github_installation(${installationId})`;
      return row ? { tenantId: row.tenant_id, integrationId: row.integration_id } : null;
    },
    listConnectedJiraIntegrations: async () => {
      const rows = await client<{ tenant_id: string; integration_id: string }[]>`
        select tenant_id::text, integration_id::text from jira_integrations_connected()`;
      return rows.map((r) => ({ tenantId: r.tenant_id, integrationId: r.integration_id }));
    },
    listTenantsWithPendingRuleConsistency: async (maxFailures) => {
      const rows = await client<{ tenant_id: string }[]>`
        select tenant_id::text from tenants_with_pending_rule_consistency(${maxFailures}::int)`;
      return rows.map((r) => r.tenant_id);
    },
    listKnowledgeVersionsToSweep: async (options) => {
      const rows = await client<
        { tenant_id: string; document_id: string; version_id: string; kind: "ingest" | "suggest" }[]
      >`
        select tenant_id::text, document_id::text, version_id::text, kind
        from knowledge_versions_to_sweep(
          ${options.pendingBefore.toISOString()}::timestamptz,
          ${options.processingBefore.toISOString()}::timestamptz,
          ${options.suggestBefore.toISOString()}::timestamptz,
          ${[...options.suggestionDocTypes]}::text[]
        )`;
      return rows.map((r) => ({
        tenantId: r.tenant_id,
        documentId: r.document_id,
        versionId: r.version_id,
        kind: r.kind,
      }));
    },
    close: () => client.end(),
  };
}
