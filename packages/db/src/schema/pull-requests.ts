// Pull request da tarefa (feature 014; ADR-0018). Fonte: contracts/modelo-de-dados.md › PullRequest. Um PR por
// tarefa; sem DELETE para o app_user. RLS e grants ficam na parte manual de migrations/0022_pull_requests.sql.
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tenants } from "./identity.js";
import { issues } from "./issues.js";

export const pullRequestStateEnum = pgEnum("pull_request_state", [
  "draft",
  "ready_for_review",
  "changes_requested",
  "approved",
  "merged",
  "closed",
]);

export const pullRequests = pgTable(
  "pull_requests",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    issueId: uuid("issue_id").notNull(),
    /** Repositório da spec na abertura. Sem FK: o repositório é apagado no desvínculo. */
    repositoryId: uuid("repository_id").notNull(),
    externalId: text("external_id").notNull(),
    number: integer("number").notNull(),
    url: text("url").notNull(),
    headBranch: text("head_branch").notNull(),
    baseBranch: text("base_branch").notNull(),
    state: pullRequestStateEnum("state").notNull(),
    /** Revisão com mudanças pedidas que não virou feedback (spec 014, P5). */
    pendingReviewLogin: text("pending_review_login"),
    pendingReviewUrl: text("pending_review_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("pull_requests_issue_key").on(t.tenantId, t.issueId),
    // É por ele que o webhook do fornecedor acha o PR.
    unique("pull_requests_repository_number_key").on(t.tenantId, t.repositoryId, t.number),
    foreignKey({
      name: "pull_requests_issue_fk",
      columns: [t.tenantId, t.issueId],
      foreignColumns: [issues.tenantId, issues.id],
    }),
    check(
      "pull_requests_pending_review_check",
      sql`(${t.pendingReviewLogin} is null) = (${t.pendingReviewUrl} is null)`,
    ),
  ],
);
