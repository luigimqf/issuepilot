// Feedback, override e mudança de escopo (feature 012). Fonte: contracts/modelo-de-dados.md › Feedback e
// Override, e ScopeChange. Nenhuma das três tem DELETE para o app_user (histórico de auditoria).
// RLS, grants e a FK de `spec_versions.created_from_feedback_id` ficam na parte manual de
// migrations/0019_feedback.sql.
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { issueStateEnum } from "./events.js";
import { tenants, users } from "./identity.js";
import { issues } from "./issues.js";
import { knowledgeDocumentVersions } from "./knowledge.js";
import { ruleVersions } from "./rules.js";

export const checkpointEnum = pgEnum("checkpoint", ["plan", "implementation", "pull_request"]);
export const feedbackSourceEnum = pgEnum("feedback_source", ["developer", "reviewer"]);
export const feedbackOutcomeEnum = pgEnum("feedback_outcome", [
  "accepted",
  "rejected_conflict",
  "scope_change",
  "overridden",
]);
export const overrideStatusEnum = pgEnum("override_status", ["requested", "approved", "denied"]);
export const scopeChangeStatusEnum = pgEnum("scope_change_status", [
  "pending",
  "approved",
  "rejected",
  "resolved_in_tracker",
]);

/** Conflito gravado no feedback (título e versão da regra ou do documento são lidos na consulta). */
export type FeedbackConflictJson =
  | {
      source: "rule";
      ruleVersionId: string;
      severity: "blocker" | "warning" | "info";
      explanation: string;
    }
  | {
      source: "document";
      documentId: string;
      documentVersionId: string;
      severity: "blocker";
      explanation: string;
    };

export interface ScopeVerdictJson {
  affectedAcceptanceCriteria: string[];
  explanation: string;
}

export const feedbacks = pgTable(
  "feedbacks",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    issueId: uuid("issue_id").notNull(),
    /** Repositório local do dev no envio. Sem FK: o repositório é apagado no desvínculo. */
    repositoryId: uuid("repository_id").notNull(),
    checkpoint: checkpointEnum("checkpoint").notNull(),
    source: feedbackSourceEnum("source").notNull(),
    /** Nulo se veio do revisor via webhook (feature 014). */
    authorUserId: uuid("author_user_id"),
    reviewerLogin: text("reviewer_login"),
    body: text("body").notNull(),
    outcome: feedbackOutcomeEnum("outcome").notNull(),
    conflicts: jsonb("conflicts")
      .$type<FeedbackConflictJson[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Mudança de escopo vista num feedback recusado por conflito; usada se o override for aprovado. */
    scopeVerdict: jsonb("scope_verdict").$type<ScopeVerdictJson>(),
    warningJustification: text("warning_justification"),
    /** Versão da spec que aplicou o feedback (gravada pelo `save_spec`). */
    resultingSpecVersion: integer("resulting_spec_version"),
    externalCommentId: text("external_comment_id"),
    /** Origem `reviewer` (feature 014): a revisão do fornecedor de que o feedback nasceu. */
    externalReviewId: text("external_review_id"),
    externalReviewUrl: text("external_review_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("feedbacks_tenant_id_id_key").on(t.tenantId, t.id),
    index("feedbacks_issue_idx").on(t.tenantId, t.issueId, t.createdAt),
    // A mesma revisão nunca vira dois feedbacks (o job do webhook pode rodar de novo).
    uniqueIndex("feedbacks_review_key")
      .on(t.tenantId, t.issueId, t.externalReviewId)
      .where(sql`${t.externalReviewId} is not null`),
    foreignKey({
      name: "feedbacks_issue_fk",
      columns: [t.tenantId, t.issueId],
      foreignColumns: [issues.tenantId, issues.id],
    }),
    foreignKey({
      name: "feedbacks_author_fk",
      columns: [t.tenantId, t.authorUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);

export const overrides = pgTable(
  "overrides",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    feedbackId: uuid("feedback_id").notNull(),
    /** Conflito com regra; nulo no conflito com documento. */
    ruleVersionId: uuid("rule_version_id"),
    /** Conflito com um trecho da base de conhecimento; nulo no conflito com regra. */
    documentVersionId: uuid("document_version_id"),
    /** Explicação do conflito, escrita pela validação no servidor. */
    explanation: text("explanation").notNull(),
    requestedBy: uuid("requested_by").notNull(),
    justification: text("justification").notNull(),
    status: overrideStatusEnum("status").notNull(),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("overrides_tenant_id_id_key").on(t.tenantId, t.id),
    // Um pedido por regra (ou documento) de cada feedback. Nulos não colidem entre si.
    unique("overrides_feedback_rule_key").on(t.tenantId, t.feedbackId, t.ruleVersionId),
    unique("overrides_feedback_document_key").on(t.tenantId, t.feedbackId, t.documentVersionId),
    index("overrides_status_idx").on(t.tenantId, t.status),
    check(
      "overrides_target_check",
      sql`(${t.ruleVersionId} is null) <> (${t.documentVersionId} is null)`,
    ),
    foreignKey({
      name: "overrides_feedback_fk",
      columns: [t.tenantId, t.feedbackId],
      foreignColumns: [feedbacks.tenantId, feedbacks.id],
    }),
    foreignKey({
      name: "overrides_rule_version_fk",
      columns: [t.tenantId, t.ruleVersionId],
      foreignColumns: [ruleVersions.tenantId, ruleVersions.id],
    }),
    foreignKey({
      name: "overrides_document_version_fk",
      columns: [t.tenantId, t.documentVersionId],
      foreignColumns: [knowledgeDocumentVersions.tenantId, knowledgeDocumentVersions.id],
    }),
    foreignKey({
      name: "overrides_requested_by_fk",
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: "overrides_decided_by_fk",
      columns: [t.tenantId, t.decidedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);

export const scopeChanges = pgTable(
  "scope_changes",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    issueId: uuid("issue_id").notNull(),
    feedbackId: uuid("feedback_id").notNull(),
    affectedAcceptanceCriteria: text("affected_acceptance_criteria")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Gerada pela validação no servidor. */
    explanation: text("explanation").notNull(),
    /** De onde a tarefa saiu: `spec_review` ou `impl_review`. */
    returnState: issueStateEnum("return_state").notNull(),
    status: scopeChangeStatusEnum("status").notNull(),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("scope_changes_tenant_id_id_key").on(t.tenantId, t.id),
    unique("scope_changes_feedback_key").on(t.tenantId, t.feedbackId),
    // Só uma mudança pendente por tarefa.
    uniqueIndex("scope_changes_pending_issue_key")
      .on(t.tenantId, t.issueId)
      .where(sql`${t.status} = 'pending'`),
    index("scope_changes_status_idx").on(t.tenantId, t.status),
    foreignKey({
      name: "scope_changes_issue_fk",
      columns: [t.tenantId, t.issueId],
      foreignColumns: [issues.tenantId, issues.id],
    }),
    foreignKey({
      name: "scope_changes_feedback_fk",
      columns: [t.tenantId, t.feedbackId],
      foreignColumns: [feedbacks.tenantId, feedbacks.id],
    }),
    foreignKey({
      name: "scope_changes_decided_by_fk",
      columns: [t.tenantId, t.decidedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);
