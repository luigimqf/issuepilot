// Acesso a integrações e chaves de dados (feature 002). Toda função recebe a transação de `withTenant`:
// o RLS garante o tenant. `encrypted_credentials` só sai daqui para o serviço que descriptografa; nunca para a API.
import { and, asc, eq, getTableColumns, isNotNull, isNull, ne } from "drizzle-orm";
import type { DbClient, Tx } from "../client.js";
import { projects, users } from "../schema/identity.js";
import { integrations, tenantDataKeys } from "../schema/integrations.js";

export type IntegrationRow = typeof integrations.$inferSelect;
export type IntegrationKind = IntegrationRow["kind"];
export type IntegrationProvider = IntegrationRow["provider"];
export type IntegrationStatus = IntegrationRow["status"];
export type TenantDataKeyRow = typeof tenantDataKeys.$inferSelect;

export async function listIntegrations(tx: Tx): Promise<IntegrationRow[]> {
  return tx.select().from(integrations).orderBy(integrations.kind);
}

/** Integração com o nome de quem conectou, para a API (GET /integrations e o teste de conexão). */
export type IntegrationView = IntegrationRow & { connectedByName: string };

function selectViews(tx: Tx) {
  return tx
    .select({ ...getTableColumns(integrations), connectedByName: users.name })
    .from(integrations)
    .innerJoin(
      users,
      and(eq(users.tenantId, integrations.tenantId), eq(users.id, integrations.connectedBy)),
    );
}

export async function listIntegrationViews(tx: Tx): Promise<IntegrationView[]> {
  return selectViews(tx).orderBy(integrations.kind);
}

export async function findIntegrationView(
  tx: Tx,
  integrationId: string,
): Promise<IntegrationView | null> {
  const [row] = await selectViews(tx).where(eq(integrations.id, integrationId));
  return row ?? null;
}

export async function findIntegration(
  tx: Tx,
  integrationId: string,
): Promise<IntegrationRow | null> {
  const [row] = await tx.select().from(integrations).where(eq(integrations.id, integrationId));
  return row ?? null;
}

export async function findIntegrationByProvider(
  tx: Tx,
  provider: IntegrationProvider,
): Promise<IntegrationRow | null> {
  const [row] = await tx.select().from(integrations).where(eq(integrations.provider, provider));
  return row ?? null;
}

/** Trava a linha durante a renovação do token (o refresh token da Atlassian é rotativo). */
export async function lockIntegration(
  tx: Tx,
  integrationId: string,
): Promise<IntegrationRow | null> {
  const [row] = await tx
    .select()
    .from(integrations)
    .where(eq(integrations.id, integrationId))
    .for("update");
  return row ?? null;
}

export type IntegrationConnectValues = Pick<
  IntegrationRow,
  | "kind"
  | "provider"
  | "status"
  | "externalAccount"
  | "externalAccountId"
  | "grantedScopes"
  | "encryptedCredentials"
  | "connectedBy"
> & { id: string; tenantId: string };

/**
 * Grava a conexão. Reconectar (depois de erro ou desconexão) reaproveita a linha do tipo e zera o estado
 * do webhook e do último teste.
 */
export async function upsertConnectedIntegration(
  tx: Tx,
  values: IntegrationConnectValues,
): Promise<IntegrationRow> {
  const fresh = {
    provider: values.provider,
    status: values.status,
    externalAccount: values.externalAccount,
    externalAccountId: values.externalAccountId,
    grantedScopes: values.grantedScopes,
    encryptedCredentials: values.encryptedCredentials,
    connectedBy: values.connectedBy,
    connectedAt: new Date(),
    webhookExternalIds: [],
    webhookExpiresAt: null,
    webhookJql: null,
    lastTestedAt: null,
    lastTestError: null,
    updatedAt: new Date(),
  };
  const [row] = await tx
    .insert(integrations)
    .values({ ...values, webhookExternalIds: [] })
    .onConflictDoUpdate({ target: [integrations.tenantId, integrations.kind], set: fresh })
    .returning();
  return row!;
}

export type IntegrationPatch = Partial<
  Pick<
    IntegrationRow,
    | "status"
    | "grantedScopes"
    | "encryptedCredentials"
    | "webhookExternalIds"
    | "webhookExpiresAt"
    | "webhookJql"
    | "lastTestedAt"
    | "lastTestError"
  >
>;

export async function updateIntegration(
  tx: Tx,
  integrationId: string,
  patch: IntegrationPatch,
): Promise<IntegrationRow> {
  const [row] = await tx
    .update(integrations)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(integrations.id, integrationId))
    .returning();
  return row!;
}

/**
 * Igual a `updateIntegration`, mas não grava numa integração desconectada (devolve `null`): a sincronização e
 * a renovação de webhooks chamam o fornecedor fora da transação, e a integração pode ter sido desconectada
 * nesse meio-tempo.
 */
export async function updateActiveIntegration(
  tx: Tx,
  integrationId: string,
  patch: IntegrationPatch,
): Promise<IntegrationRow | null> {
  const [row] = await tx
    .update(integrations)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(integrations.id, integrationId), ne(integrations.status, "disconnected")))
    .returning();
  return row ?? null;
}

/**
 * Chaves do Jira dos projetos ativos (não arquivados) com chave definida, na ordem em que foram criados:
 * o filtro do webhook fica estável enquanto o conjunto não muda.
 */
export async function listMappedIssueTrackerProjectKeys(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ key: projects.issueTrackerProjectKey })
    .from(projects)
    .where(and(isNotNull(projects.issueTrackerProjectKey), isNull(projects.archivedAt)))
    .orderBy(asc(projects.createdAt), asc(projects.id));
  return rows.map((r) => r.key!);
}

// ───────────── Chave de dados do tenant ─────────────

export async function findTenantDataKey(tx: Tx): Promise<TenantDataKeyRow | null> {
  const [row] = await tx.select().from(tenantDataKeys);
  return row ?? null;
}

/** Grava a chave de dados se o tenant ainda não tiver uma; devolve a que ficou valendo (sem corrida). */
export async function insertTenantDataKeyIfAbsent(
  tx: Tx,
  values: { tenantId: string; encryptedDataKey: Buffer; masterKeyRef: string },
): Promise<TenantDataKeyRow> {
  await tx
    .insert(tenantDataKeys)
    .values(values)
    .onConflictDoNothing({ target: tenantDataKeys.tenantId });
  const [row] = await tx
    .select()
    .from(tenantDataKeys)
    .where(eq(tenantDataKeys.tenantId, values.tenantId));
  return row!;
}

/**
 * Leitura e gravação da chave de dados do tenant no formato que o `CredentialVault` de
 * @issue-pilot/integrations espera (`DataKeyStore`), dentro da transação do tenant.
 */
export function tenantDataKeyStore(tx: Tx) {
  return {
    async find(tenantId: string) {
      const row = await findTenantDataKey(tx);
      return row && row.tenantId === tenantId
        ? { encryptedDataKey: row.encryptedDataKey, masterKeyRef: row.masterKeyRef }
        : null;
    },
    async insertIfAbsent(
      tenantId: string,
      key: { encryptedDataKey: Buffer; masterKeyRef: string },
    ) {
      const row = await insertTenantDataKeyIfAbsent(tx, { tenantId, ...key });
      return { encryptedDataKey: row.encryptedDataKey, masterKeyRef: row.masterKeyRef };
    },
  };
}

/**
 * Persistência das credenciais no formato que `jiraAccessTokenFor` (@issue-pilot/integrations) espera
 * (`IntegrationCredentialStore`): a API e o worker usam o mesmo caminho de leitura, trava e gravação.
 */
export function credentialStore(db: Pick<DbClient, "withTenant">) {
  return {
    withTenant: <T>(tenantId: string, fn: (tx: Tx) => Promise<T>) => db.withTenant(tenantId, fn),
    find: findIntegration,
    lock: lockIntegration,
    async saveCredentials(
      tx: Tx,
      integrationId: string,
      values: { encryptedCredentials: Buffer; grantedScopes: string[] },
    ): Promise<void> {
      await updateIntegration(tx, integrationId, values);
    },
    dataKeys: tenantDataKeyStore,
  };
}

/**
 * Persistência do webhook do Jira no formato que `syncJiraWebhook` (@issue-pilot/integrations) espera
 * (`JiraWebhookStore`): a API e o worker sincronizam pelo mesmo caminho.
 */
export function jiraWebhookStore(db: Pick<DbClient, "withTenant">) {
  return {
    findJiraIntegration: (tenantId: string) =>
      db.withTenant(tenantId, (tx) => findIntegrationByProvider(tx, "jira")),
    readForSync: (tenantId: string, integrationId: string) =>
      db.withTenant(tenantId, async (tx) => ({
        integration: await findIntegration(tx, integrationId),
        keys: await listMappedIssueTrackerProjectKeys(tx),
      })),
    saveWebhook: async (
      tenantId: string,
      integrationId: string,
      values: Pick<IntegrationRow, "webhookExternalIds" | "webhookJql" | "webhookExpiresAt">,
    ): Promise<boolean> =>
      (await db.withTenant(tenantId, (tx) =>
        updateActiveIntegration(tx, integrationId, values),
      )) !== null,
  };
}
