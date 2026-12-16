// Linhas do banco → DTOs do contrato (packages/contracts). Datas em ISO 8601 UTC.
import type {
  CliToken,
  Invitation,
  Role,
  RoleAssignment,
  Tenant,
  User,
} from "@issue-pilot/contracts";
import type {
  AssignmentRow,
  CliTokenRow,
  InvitationRow,
  RoleRow,
  TenantRow,
  UserRow,
} from "@issue-pilot/db";
import type { Permission } from "@issue-pilot/domain";

export function toTenant(row: TenantRow): Tenant {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    gateIterationLimit: row.gateIterationLimit,
    scopeChangeApprover: row.scopeChangeApprover,
    onboardingStep: row.onboardingStep ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toRoleAssignment(row: AssignmentRow): RoleAssignment {
  return { id: row.id, roleKey: row.roleKey, projectId: row.projectId };
}

export function toUser(row: UserRow, assignments?: readonly AssignmentRow[]): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    status: row.status,
    // Só se está vinculada: o id e o nome da conta nunca saem daqui (ADR-0016).
    issueTrackerAccountLinked: row.issueTrackerAccountId !== null,
    ...(assignments ? { roleAssignments: assignments.map(toRoleAssignment) } : {}),
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
  };
}

export function toRole(row: RoleRow): Role {
  return { id: row.id, key: row.key, name: row.name, permissions: row.permissions as Permission[] };
}

export function toInvitation(row: InvitationRow): Invitation {
  return {
    id: row.id,
    email: row.email,
    roles: row.roles.map((r) => ({ roleKey: r.roleKey, projectId: r.projectId ?? null })),
    status: row.status,
    expiresAt: row.expiresAt.toISOString(),
  };
}

/** Token de CLI sem o valor nem o hash. */
export function toCliToken(row: CliTokenRow): CliToken {
  return {
    id: row.id,
    label: row.label,
    pluginVersion: row.pluginVersion ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}
