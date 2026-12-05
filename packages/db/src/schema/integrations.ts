// Integrações, chaves de dados por tenant e mapeamento de status (feature 002). Fonte: contracts/modelo-de-dados.md.
// RLS, policies e o backfill do mapeamento padrão ficam na parte manual de migrations/0002_integrations.sql.
import { sql } from "drizzle-orm";
import {
  check,
  customType,
  foreignKey,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { issueStateEnum } from "./events.js";
import { projects, tenants, users } from "./identity.js";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const integrationKindEnum = pgEnum("integration_kind", ["issue_tracker", "git"]);
export const integrationProviderEnum = pgEnum("integration_provider", ["jira", "github"]);
export const integrationStatusEnum = pgEnum("integration_status", [
  "connected",
  "error",
  "disconnected",
]);

export const integrations = pgTable(
  "integrations",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    kind: integrationKindEnum("kind").notNull(),
    provider: integrationProviderEnum("provider").notNull(),
    status: integrationStatusEnum("status").notNull(),
    /** Exibição. Jira: URL do site; GitHub: login da organização ou conta. */
    externalAccount: text("external_account").notNull(),
    /** Jira: cloudId; GitHub: id da instalação (roteia o webhook, ADR-0008). */
    externalAccountId: text("external_account_id").notNull(),
    grantedScopes: text("granted_scopes").array().notNull(),
    /** AES-256-GCM com a chave de dados do tenant. Nulo no GitHub (token de instalação é emitido na hora). */
    encryptedCredentials: bytea("encrypted_credentials"),
    webhookExternalIds: text("webhook_external_ids")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    webhookExpiresAt: timestamp("webhook_expires_at", { withTimezone: true }),
    /** Filtro registrado no webhook do Jira; nulo = sem webhook (nenhum projeto mapeado). */
    webhookJql: text("webhook_jql"),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastTestError: text("last_test_error"),
    connectedBy: uuid("connected_by").notNull(),
    /** Última conexão ou reconexão (o `updated_at` muda a cada teste de conexão). */
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [
    unique("integrations_tenant_id_id_key").on(t.tenantId, t.id),
    unique("integrations_tenant_id_kind_key").on(t.tenantId, t.kind),
    // Entre tenants: uma instalação do GitHub roteia para um só tenant (ADR-0008).
    uniqueIndex("integrations_github_installation_key")
      .on(t.provider, t.externalAccountId)
      .where(sql`${t.provider} = 'github' and ${t.status} <> 'disconnected'`),
    foreignKey({
      name: "integrations_connected_by_fk",
      columns: [t.tenantId, t.connectedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);

/** Chave de dados por tenant (envelope encryption, Q13). A chave em claro nunca é gravada. */
export const tenantDataKeys = pgTable("tenant_data_keys", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id),
  encryptedDataKey: bytea("encrypted_data_key").notNull(),
  /** ARN/alias da chave no KMS, ou `local`. */
  masterKeyRef: text("master_key_ref").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const statusMappings = pgTable(
  "status_mappings",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    /** Nulo = padrão do tenant; projeto sobrepõe. */
    projectId: uuid("project_id"),
    state: issueStateEnum("state").notNull(),
    /** Id do status no issue tracker; nulo = só labels. */
    externalStatus: text("external_status"),
    externalStatusName: text("external_status_name"),
    labels: text("labels")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "status_mappings_project_fk",
      columns: [t.tenantId, t.projectId],
      foreignColumns: [projects.tenantId, projects.id],
    }),
    uniqueIndex("status_mappings_scope_state_key").on(
      t.tenantId,
      sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.state,
    ),
    check(
      "status_mappings_status_or_label",
      sql`${t.externalStatus} is not null or cardinality(${t.labels}) > 0`,
    ),
  ],
);
