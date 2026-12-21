// Log imutável de eventos de domínio. Fonte: contracts/modelo-de-dados.md › DomainEvent.
// Append-only: REVOKE UPDATE/DELETE do app_user e trigger na parte manual de migrations/0001_identity.sql.
import {
  bigint,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { tenants } from "./identity.js";

export const actorTypeEnum = pgEnum("actor_type", ["user", "agent", "system", "webhook"]);

export const issueStateEnum = pgEnum("issue_state", [
  "needs_info",
  "ready",
  "spec_generating",
  "spec_review",
  "spec_approved",
  "implementing",
  "quality_check",
  "impl_review",
  "pr_draft",
  "in_code_review",
  "done",
  "escalated",
]);

export const domainEvents = pgTable(
  "domain_events",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    projectId: uuid("project_id"),
    teamId: uuid("team_id"),
    issueId: uuid("issue_id"),
    actorType: actorTypeEnum("actor_type").notNull(),
    actorId: text("actor_id"),
    onBehalfOfUserId: uuid("on_behalf_of_user_id"),
    eventType: text("event_type").notNull(),
    fromState: issueStateEnum("from_state"),
    toState: issueStateEnum("to_state"),
    specVersion: integer("spec_version"),
    ruleVersionIds: uuid("rule_version_ids").array(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("domain_events_tenant_occurred_idx").on(t.tenantId, t.occurredAt),
    index("domain_events_tenant_issue_occurred_idx").on(t.tenantId, t.issueId, t.occurredAt),
    index("domain_events_tenant_type_occurred_idx").on(t.tenantId, t.eventType, t.occurredAt),
    // Feature 015 (auditoria): filtro por projeto (escopo de quem lê) e por ator.
    index("domain_events_tenant_project_occurred_idx").on(t.tenantId, t.projectId, t.occurredAt),
    index("domain_events_tenant_actor_occurred_idx").on(t.tenantId, t.actorId, t.occurredAt),
  ],
);
