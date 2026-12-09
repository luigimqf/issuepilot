// Repositórios vinculados a projetos (feature 003). Fonte: contracts/modelo-de-dados.md › Repository.
// A tabela `projects` fica em identity.ts (nasceu na 001 para a FK de role_assignments).
// RLS, policies e funções SECURITY DEFINER ficam na parte manual de migrations/0004_projects_repositories.sql.
import { sql } from "drizzle-orm";
import { foreignKey, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { projects, tenants } from "./identity.js";
import { integrationProviderEnum } from "./integrations.js";

export const claudeMdStatusEnum = pgEnum("claude_md_status", [
  "unknown",
  "missing",
  "invalid",
  "valid",
]);

export const repositories = pgTable(
  "repositories",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    projectId: uuid("project_id").notNull(),
    provider: integrationProviderEnum("provider").notNull(),
    /** Id do repositório no provedor. */
    externalId: text("external_id").notNull(),
    /** `dono/nome`. */
    fullName: text("full_name").notNull(),
    defaultBranch: text("default_branch").notNull(),
    claudeMdStatus: claudeMdStatusEnum("claude_md_status").notNull().default("unknown"),
    /** Commit em que o CLAUDE.md foi validado. */
    claudeMdCommitSha: text("claude_md_commit_sha"),
    claudeMdMissingSections: text("claude_md_missing_sections")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    claudeMdCheckedAt: timestamp("claude_md_checked_at", { withTimezone: true }),
    /** SHA-256 do conteúdo validado pelo servidor (feature 008); nunca o conteúdo (ADR-0011). */
    claudeMdContentSha256: text("claude_md_content_sha256"),
    /** Hash do conteúdo já comparado com todas as regras efetivas (checagem `CLAUDE.md` × regra). */
    claudeMdConsistencySha256: text("claude_md_consistency_sha256"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("repositories_tenant_id_id_key").on(t.tenantId, t.id),
    unique("repositories_tenant_id_provider_external_id_key").on(
      t.tenantId,
      t.provider,
      t.externalId,
    ),
    unique("repositories_tenant_id_full_name_key").on(t.tenantId, t.fullName),
    foreignKey({
      name: "repositories_project_fk",
      columns: [t.tenantId, t.projectId],
      foreignColumns: [projects.tenantId, projects.id],
    }),
  ],
);
