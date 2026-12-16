import { z } from "zod";
import { pageMetaSchema, pageQuerySchema } from "./common.js";

// Schemas de identidade (feature 001) espelhando contracts/openapi.yaml.
// Mensagens customizadas são os textos da spec (specs/features/001-tenancy-rbac/spec.md).

export const MESSAGES = {
  invalidEmail: "Informe um e-mail válido.",
  invalidIterationLimit: "O limite precisa estar entre 1 e 10.",
} as const;

export const ROLE_KEYS = ["tenant_admin", "tech_lead", "po", "developer", "auditor"] as const;
export const roleKeySchema = z.enum(ROLE_KEYS);
export type RoleKey = z.infer<typeof roleKeySchema>;

export const PERMISSIONS = [
  "users.manage",
  "integrations.manage",
  "status_mappings.manage",
  "company_profile.manage",
  "projects.manage",
  "rules.manage",
  "issue_templates.manage",
  "knowledge.upload",
  "pipeline.execute",
  "overrides.approve",
  "scope_changes.approve",
  "audit.read",
  "config_health.read",
] as const;
export const permissionSchema = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof permissionSchema>;

export const TENANT_STATUSES = ["active", "suspended"] as const;
export const SCOPE_CHANGE_APPROVERS = ["po_only", "po_or_tech_lead"] as const;
export const ONBOARDING_STEPS = [
  "company",
  "integrations",
  "users",
  "rules_and_documents",
  "first_project",
  "done",
] as const;
export const USER_STATUSES = ["active", "deactivated"] as const;
export const INVITATION_STATUSES = ["pending", "accepted", "revoked", "expired"] as const;

export const SLUG_PATTERN = "^[a-z0-9-]{2,40}$";

const email = () => z.email({ error: MESSAGES.invalidEmail });
const iterationLimit = () =>
  z.int({ error: MESSAGES.invalidIterationLimit }).min(1, MESSAGES.invalidIterationLimit).max(10, MESSAGES.invalidIterationLimit);

// ── Tenant ──

export const tenantSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(TENANT_STATUSES),
  gateIterationLimit: z.int().min(1).max(10),
  scopeChangeApprover: z.enum(SCOPE_CHANGE_APPROVERS).optional(),
  onboardingStep: z.enum(ONBOARDING_STEPS).nullable().optional(),
  createdAt: z.iso.datetime(),
});
export type Tenant = z.infer<typeof tenantSchema>;

export const tenantCreateInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().regex(new RegExp(SLUG_PATTERN)),
  adminEmail: email(),
});
export type TenantCreateInput = z.infer<typeof tenantCreateInputSchema>;

export const tenantSettingsInputSchema = z.object({
  gateIterationLimit: iterationLimit().optional(),
  scopeChangeApprover: z.enum(SCOPE_CHANGE_APPROVERS).optional(),
  onboardingStep: z.enum(ONBOARDING_STEPS).optional(),
});
export type TenantSettingsInput = z.infer<typeof tenantSettingsInputSchema>;

/** Corpo de PATCH /platform/tenants/{tenantId}. */
export const tenantStatusInputSchema = z.object({
  status: z.enum(TENANT_STATUSES),
});
export type TenantStatusInput = z.infer<typeof tenantStatusInputSchema>;

export const tenantListSchema = z.object({
  data: z.array(tenantSchema).optional(),
  meta: pageMetaSchema.optional(),
});

// ── Papéis e atribuições ──

export const roleAssignmentSchema = z.object({
  id: z.uuid(),
  roleKey: roleKeySchema,
  projectId: z.uuid().nullable().optional(),
});
export type RoleAssignment = z.infer<typeof roleAssignmentSchema>;

export const roleAssignmentInputSchema = z.object({
  roleKey: roleKeySchema,
  projectId: z.uuid().nullable().optional(),
});
export type RoleAssignmentInput = z.infer<typeof roleAssignmentInputSchema>;

export const roleSchema = z.object({
  id: z.uuid(),
  key: roleKeySchema,
  name: z.string(),
  permissions: z.array(permissionSchema),
});
export type Role = z.infer<typeof roleSchema>;

export const roleListSchema = z.object({
  data: z.array(roleSchema).optional(),
});

// ── Usuários ──

export const userSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.string(),
  status: z.enum(USER_STATUSES),
  /** Se a conta do Jira está vinculada; o id da conta nunca sai pela API (ADR-0016). */
  issueTrackerAccountLinked: z.boolean(),
  roleAssignments: z.array(roleAssignmentSchema).optional(),
  lastLoginAt: z.iso.datetime().nullable().optional(),
});
export type User = z.infer<typeof userSchema>;

/**
 * Corpo de PATCH /users/{userId} (minProperties: 1). Estrito: a conta do Jira, que o Admin informava até a
 * feature 016, é recusada mesmo junto com outro campo (cada usuário vincula a própria, ADR-0016).
 */
export const userUpdateInputSchema = z
  .strictObject({
    status: z.enum(USER_STATUSES).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { error: "Informe ao menos um campo." });
export type UserUpdateInput = z.infer<typeof userUpdateInputSchema>;

/** Query de GET /users (Page, PageSize e busca `q`). */
export const userListQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(200).optional(),
});
export type UserListQuery = z.infer<typeof userListQuerySchema>;

export const userListSchema = z.object({
  data: z.array(userSchema).optional(),
  meta: pageMetaSchema.optional(),
});

export const effectivePermissionSchema = z.object({
  permission: permissionSchema,
  projectId: z.uuid().nullable(),
});
export type EffectivePermission = z.infer<typeof effectivePermissionSchema>;

export const meSchema = z.object({
  user: userSchema,
  tenant: tenantSchema,
  permissions: z.array(effectivePermissionSchema),
  /** Endereço do console (`APP_URL`), para o plugin apontar telas. */
  consoleUrl: z.url(),
});
export type Me = z.infer<typeof meSchema>;

// ── Convites ──

export const invitationSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  roles: z.array(roleAssignmentInputSchema),
  status: z.enum(INVITATION_STATUSES),
  expiresAt: z.iso.datetime(),
});
export type Invitation = z.infer<typeof invitationSchema>;

export const invitationInputSchema = z.object({
  email: email(),
  roles: z.array(roleAssignmentInputSchema).min(1),
});
export type InvitationInput = z.infer<typeof invitationInputSchema>;

export const invitationListQuerySchema = z.object({
  status: z.enum(INVITATION_STATUSES).optional(),
});

export const invitationListSchema = z.object({
  data: z.array(invitationSchema).optional(),
});
