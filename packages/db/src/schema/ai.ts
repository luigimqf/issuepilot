// IA no servidor (ADR-0007): achados de consistência e consumo. Nascem na feature 005.
// Fonte: contracts/modelo-de-dados.md › ConsistencyFinding e AiUsageRecord.
// RLS, policies, grants e triggers ficam na parte manual de migrations/0007_rules.sql.
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { tenants } from "./identity.js";

export const consistencyKindEnum = pgEnum("consistency_kind", ["rule_rule", "claude_md_rule"]);
export const aiOperationEnum = pgEnum("ai_operation", [
  "rule_conflict_check",
  "rule_suggestion",
  "consistency_check",
  "embedding",
]);

export const consistencyFindings = pgTable(
  "consistency_findings",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    kind: consistencyKindEnum("kind").notNull(),
    /** Em `claude_md_rule` (feature 008); nulo em `rule_rule`. Sem FK: o repositório é apagado no desvínculo. */
    repositoryId: uuid("repository_id"),
    /** Em `claude_md_rule`: commit do `CLAUDE.md` julgado. */
    claudeMdCommitSha: text("claude_md_commit_sha"),
    /** 1 (`claude_md_rule`) ou 2 (`rule_rule`) ids de `rule_versions`, em ordem crescente. */
    ruleVersionIds: uuid("rule_version_ids").array().notNull(),
    explanation: text("explanation").notNull(),
    /** Preenchido quando uma das partes muda ou deixa de valer. */
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Um achado aberto por par de regras, ou por repositório e regra (a reexecução do job não duplica).
    uniqueIndex("consistency_findings_open_key")
      .on(
        t.tenantId,
        t.kind,
        sql`coalesce(${t.repositoryId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        t.ruleVersionIds,
      )
      .where(sql`${t.resolvedAt} is null`),
    index("consistency_findings_open_repository_idx")
      .on(t.tenantId, t.repositoryId)
      .where(sql`${t.resolvedAt} is null`),
  ],
);

export const aiUsageRecords = pgTable(
  "ai_usage_records",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    /** Nulo em operações sem tarefa. FK composta para `issues` na parte manual da 0014_issues. */
    issueId: uuid("issue_id"),
    operation: aiOperationEnum("operation").notNull(),
    /** `anthropic` / `voyage` (ou `fake` nos testes). */
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull(),
    /** 0 para embeddings. */
    outputTokens: integer("output_tokens").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("ai_usage_records_tenant_id_created_at_idx").on(t.tenantId, t.createdAt),
    index("ai_usage_records_tenant_id_issue_id_idx").on(t.tenantId, t.issueId),
  ],
);
