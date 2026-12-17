// Spec, versões e tarefas do plano (feature 011). Fonte: contracts/modelo-de-dados.md › Spec, SpecVersion e
// PlanTask. `spec_versions` é somente inserção; `specs` e `plan_tasks` não têm DELETE para o app_user.
// RLS, grants e o trigger ficam na parte manual de migrations/0017_specs.sql.
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tenants, users } from "./identity.js";
import { issues } from "./issues.js";

export const planTaskStatusEnum = pgEnum("plan_task_status", ["pending", "done", "invalidated"]);

export const specs = pgTable(
  "specs",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    issueId: uuid("issue_id").notNull(),
    currentVersion: integer("current_version").notNull(),
    /** Versão aprovada no checkpoint 1; só o `approve` grava. */
    approvedVersion: integer("approved_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("specs_tenant_id_id_key").on(t.tenantId, t.id),
    unique("specs_tenant_id_issue_id_key").on(t.tenantId, t.issueId),
    foreignKey({
      name: "specs_issue_fk",
      columns: [t.tenantId, t.issueId],
      foreignColumns: [issues.tenantId, issues.id],
    }),
  ],
);

export interface SpecAcceptanceCriterion {
  code: string;
  text: string;
}

export interface SpecSources {
  ruleVersionIds: string[];
  documentVersionIds: string[];
  claudeMdCommitSha: string;
}

export const specVersions = pgTable(
  "spec_versions",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    specId: uuid("spec_id").notNull(),
    version: integer("version").notNull(),
    /** Repositório para o qual a versão foi escrita. Sem FK: o repositório é apagado no desvínculo. */
    repositoryId: uuid("repository_id").notNull(),
    contentMd: text("content_md").notNull(),
    planJson: jsonb("plan_json").$type<Record<string, unknown>>().notNull(),
    contentSha256: text("content_sha256").notNull(),
    acceptanceCriteria: jsonb("acceptance_criteria").$type<SpecAcceptanceCriterion[]>().notNull(),
    sources: jsonb("sources").$type<SpecSources>().notNull(),
    /** FK composta para `feedbacks` e único parcial, na parte manual da 0019_feedback. */
    createdFromFeedbackId: uuid("created_from_feedback_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("spec_versions_tenant_id_spec_id_version_key").on(t.tenantId, t.specId, t.version),
    foreignKey({
      name: "spec_versions_spec_fk",
      columns: [t.tenantId, t.specId],
      foreignColumns: [specs.tenantId, specs.id],
    }),
    foreignKey({
      name: "spec_versions_created_by_fk",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);

export const planTasks = pgTable(
  "plan_tasks",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    specId: uuid("spec_id").notNull(),
    /** `T-n`; único por spec e nunca reaproveitado. */
    code: text("code").notNull(),
    description: text("description").notNull(),
    coversAcceptanceCriteria: text("covers_acceptance_criteria")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    expectedTests: text("expected_tests"),
    status: planTaskStatusEnum("status").notNull(),
    introducedInVersion: integer("introduced_in_version").notNull(),
    invalidatedInVersion: integer("invalidated_in_version"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedCommitSha: text("completed_commit_sha"),
    /** Reversão de uma tarefa invalidada que já tinha sido concluída (feature 013). */
    revertedAt: timestamp("reverted_at", { withTimezone: true }),
    revertedCommitSha: text("reverted_commit_sha"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("plan_tasks_tenant_id_spec_id_code_key").on(t.tenantId, t.specId, t.code),
    foreignKey({
      name: "plan_tasks_spec_fk",
      columns: [t.tenantId, t.specId],
      foreignColumns: [specs.tenantId, specs.id],
    }),
    check(
      "plan_tasks_reverted_check",
      sql`(${t.revertedAt} is null) = (${t.revertedCommitSha} is null) and (${t.revertedAt} is null or (${t.status} = 'invalidated' and ${t.completedAt} is not null))`,
    ),
  ],
);
