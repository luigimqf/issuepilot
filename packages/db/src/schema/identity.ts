// Identidade e multi-tenant (feature 001). Fonte: contracts/modelo-de-dados.md.
// RLS, policies, grants e funções SECURITY DEFINER ficam na parte manual de migrations/0001_identity.sql.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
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

/** citext (extensão criada pelo db:bootstrap): e-mails únicos sem diferenciar maiúsculas. */
const citext = customType<{ data: string }>({ dataType: () => "citext" });

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const roleKeyEnum = pgEnum("role_key", [
  "tenant_admin",
  "tech_lead",
  "po",
  "developer",
  "auditor",
]);

export const tenants = pgTable(
  "tenants",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    workosOrganizationId: text("workos_organization_id").notNull(),
    status: text("status", { enum: ["active", "suspended"] })
      .notNull()
      .default("active"),
    gateIterationLimit: integer("gate_iteration_limit").notNull().default(3),
    scopeChangeApprover: text("scope_change_approver", { enum: ["po_only", "po_or_tech_lead"] })
      .notNull()
      .default("po_only"),
    onboardingStep: text("onboarding_step", {
      enum: ["company", "integrations", "users", "rules_and_documents", "first_project", "done"],
    }),
    ...timestamps,
  },
  (t) => [
    unique("tenants_slug_key").on(t.slug),
    unique("tenants_workos_organization_id_key").on(t.workosOrganizationId),
    check("tenants_name_length", sql`char_length(${t.name}) between 2 and 120`),
    check("tenants_slug_format", sql`${t.slug} ~ '^[a-z0-9-]{2,40}$'`),
    check("tenants_status_check", sql`${t.status} in ('active', 'suspended')`),
    check("tenants_gate_iteration_limit_range", sql`${t.gateIterationLimit} between 1 and 10`),
    check(
      "tenants_scope_change_approver_check",
      sql`${t.scopeChangeApprover} in ('po_only', 'po_or_tech_lead')`,
    ),
    check(
      "tenants_onboarding_step_check",
      sql`${t.onboardingStep} in ('company', 'integrations', 'users', 'rules_and_documents', 'first_project', 'done')`,
    ),
  ],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    workosUserId: text("workos_user_id").notNull(),
    email: citext("email").notNull(),
    name: text("name").notNull(),
    /** Conta do Jira, vinculada pelo próprio usuário ou pelo e-mail (ADR-0016); nunca sai pela API. */
    issueTrackerAccountId: text("issue_tracker_account_id"),
    issueTrackerAccountName: text("issue_tracker_account_name"),
    /** A pessoa desvinculou a própria conta: o vínculo por e-mail não vale para ela até vincular de novo. */
    issueTrackerAutoLinkDisabledAt: timestamp("issue_tracker_auto_link_disabled_at", {
      withTimezone: true,
    }),
    gitAccountLogin: text("git_account_login"),
    status: text("status", { enum: ["active", "deactivated"] })
      .notNull()
      .default("active"),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    firstStepsDismissedAt: timestamp("first_steps_dismissed_at", { withTimezone: true }),
    /** Passos informativos marcados como feitos (ids de `FirstStepId`). */
    firstStepsAcknowledged: text("first_steps_acknowledged")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ...timestamps,
  },
  (t) => [
    unique("users_tenant_id_id_key").on(t.tenantId, t.id),
    unique("users_tenant_id_email_key").on(t.tenantId, t.email),
    unique("users_tenant_id_workos_user_id_key").on(t.tenantId, t.workosUserId),
    uniqueIndex("users_tracker_account_key")
      .on(t.tenantId, t.issueTrackerAccountId)
      .where(sql`${t.issueTrackerAccountId} is not null`),
    check("users_status_check", sql`${t.status} in ('active', 'deactivated')`),
  ],
);

export const roles = pgTable(
  "roles",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    key: roleKeyEnum("key").notNull(),
    name: text("name").notNull(),
    permissions: text("permissions").array().notNull(),
    isSystem: boolean("is_system").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    unique("roles_tenant_id_id_key").on(t.tenantId, t.id),
    unique("roles_tenant_id_key_key").on(t.tenantId, t.key),
  ],
);

/** Só o schema nesta feature (FK de role_assignments.project_id); API e tela na feature 003. */
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    name: text("name").notNull(),
    issueTrackerProjectKey: text("issue_tracker_project_key"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("projects_tenant_id_id_key").on(t.tenantId, t.id),
    unique("projects_tenant_id_name_key").on(t.tenantId, t.name),
    unique("projects_tenant_id_issue_tracker_project_key_key").on(
      t.tenantId,
      t.issueTrackerProjectKey,
    ),
  ],
);

export const roleAssignments = pgTable(
  "role_assignments",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userId: uuid("user_id").notNull(),
    roleId: uuid("role_id").notNull(),
    projectId: uuid("project_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "role_assignments_user_fk",
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: "role_assignments_role_fk",
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
    }),
    foreignKey({
      name: "role_assignments_project_fk",
      columns: [t.tenantId, t.projectId],
      foreignColumns: [projects.tenantId, projects.id],
    }),
    foreignKey({
      name: "role_assignments_created_by_fk",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex("role_assignments_unique_scope").on(
      t.tenantId,
      t.userId,
      t.roleId,
      sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
  ],
);

export type InvitationRole = {
  roleKey: (typeof roleKeyEnum.enumValues)[number];
  projectId?: string | null;
};

export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    email: citext("email").notNull(),
    roles: jsonb("roles").$type<InvitationRole[]>().notNull(),
    workosInvitationId: text("workos_invitation_id"),
    status: text("status", { enum: ["pending", "accepted", "revoked", "expired"] })
      .notNull()
      .default("pending"),
    /** Nulo = convite criado pelo Platform Admin (primeiro Tenant Admin). */
    invitedBy: uuid("invited_by"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "invitations_invited_by_fk",
      columns: [t.tenantId, t.invitedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex("invitations_pending_email_key")
      .on(t.tenantId, t.email)
      .where(sql`${t.status} = 'pending'`),
    check(
      "invitations_status_check",
      sql`${t.status} in ('pending', 'accepted', 'revoked', 'expired')`,
    ),
    check(
      "invitations_roles_not_empty",
      sql`jsonb_typeof(${t.roles}) = 'array' and jsonb_array_length(${t.roles}) >= 1`,
    ),
  ],
);

/** bytea (hash SHA-256 do token de CLI). */
const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/**
 * Token de CLI (feature 007, ADR-0005): só o hash do token. Nunca é apagado; revogar é `revoked_at`.
 * RLS, grants e as funções SECURITY DEFINER ficam na parte manual de migrations/0012_cli_tokens.sql.
 */
export const cliTokens = pgTable(
  "cli_tokens",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userId: uuid("user_id").notNull(),
    tokenHash: bytea("token_hash").notNull(),
    label: text("label").notNull(),
    pluginVersion: text("plugin_version"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("cli_tokens_token_hash_key").on(t.tokenHash),
    index("cli_tokens_tenant_id_user_id_idx").on(t.tenantId, t.userId),
    foreignKey({
      name: "cli_tokens_user_fk",
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);
