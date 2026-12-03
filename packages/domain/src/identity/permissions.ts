// Permissões, papéis base e permissões efetivas (specs/product.md §2). Sem I/O.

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
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_KEYS = ["tenant_admin", "tech_lead", "po", "developer", "auditor"] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export type ScopeChangeApprover = "po_only" | "po_or_tech_lead";

export interface BaseRole {
  name: string;
  permissions: readonly Permission[];
}

/**
 * Matriz dos 5 papéis base. `scope_changes.approve` do Tech Lead não entra aqui: depende da
 * configuração do tenant (`scopeChangeApprover = po_or_tech_lead`) e é somada em `resolveEffectivePermissions`.
 */
export const BASE_ROLES: Readonly<Record<RoleKey, BaseRole>> = {
  tenant_admin: {
    name: "Tenant Admin",
    permissions: [
      "users.manage",
      "integrations.manage",
      "status_mappings.manage",
      "company_profile.manage",
      "projects.manage",
      "rules.manage",
      "issue_templates.manage",
      "knowledge.upload",
      "overrides.approve",
      "audit.read",
      "config_health.read",
    ],
  },
  tech_lead: {
    name: "Tech Lead",
    permissions: [
      "projects.manage",
      "rules.manage",
      "issue_templates.manage",
      "knowledge.upload",
      "pipeline.execute",
      "overrides.approve",
      "audit.read",
      "config_health.read",
    ],
  },
  po: {
    name: "PO / PM",
    permissions: [
      "status_mappings.manage",
      "company_profile.manage",
      "issue_templates.manage",
      "knowledge.upload",
      "scope_changes.approve",
    ],
  },
  developer: { name: "Developer", permissions: ["pipeline.execute"] },
  auditor: { name: "Auditor", permissions: ["audit.read"] },
};

/** Uma atribuição de papel com as permissões do papel (como gravadas em `roles.permissions`). */
export interface RoleAssignmentGrant {
  roleKey: RoleKey;
  permissions: readonly Permission[];
  /** Nulo = tenant inteiro. */
  projectId: string | null;
}

export interface EffectivePermission {
  permission: Permission;
  /** Nulo = tenant inteiro. */
  projectId: string | null;
}

export interface PermissionSettings {
  scopeChangeApprover: ScopeChangeApprover;
}

/**
 * Permissões efetivas de um usuário a partir das atribuições. Uma permissão no tenant inteiro
 * absorve a mesma permissão restrita a projeto. Resultado sem duplicatas, em ordem estável.
 */
export function resolveEffectivePermissions(
  assignments: readonly RoleAssignmentGrant[],
  settings: PermissionSettings,
): EffectivePermission[] {
  const tenantWide = new Set<Permission>();
  const byProject = new Map<Permission, Set<string>>();

  const add = (permission: Permission, projectId: string | null) => {
    if (projectId === null) {
      tenantWide.add(permission);
      return;
    }
    const projects = byProject.get(permission) ?? new Set<string>();
    projects.add(projectId);
    byProject.set(permission, projects);
  };

  for (const assignment of assignments) {
    for (const permission of assignment.permissions) add(permission, assignment.projectId);
    if (assignment.roleKey === "tech_lead" && settings.scopeChangeApprover === "po_or_tech_lead") {
      add("scope_changes.approve", assignment.projectId);
    }
  }

  const result: EffectivePermission[] = [];
  for (const permission of PERMISSIONS) {
    if (tenantWide.has(permission)) {
      result.push({ permission, projectId: null });
      continue;
    }
    for (const projectId of [...(byProject.get(permission) ?? [])].sort()) {
      result.push({ permission, projectId });
    }
  }
  return result;
}

/**
 * O usuário tem a permissão? Sem `projectId`, exige a permissão no tenant inteiro;
 * com `projectId`, vale a do tenant inteiro ou a restrita àquele projeto.
 */
export function can(
  permissions: readonly EffectivePermission[],
  permission: Permission,
  projectId?: string | null,
): boolean {
  return permissions.some(
    (p) =>
      p.permission === permission &&
      (p.projectId === null || (projectId != null && p.projectId === projectId)),
  );
}

/** O usuário enxerga o projeto (alguma atribuição no tenant inteiro ou no próprio projeto)? */
export function hasAccessToProject(
  permissions: readonly EffectivePermission[],
  projectId: string,
): boolean {
  return permissions.some((p) => p.projectId === null || p.projectId === projectId);
}
