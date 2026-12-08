// Escopo da regra: onde ela vale, com quais outras pode valer junto e quem a lê ou gerencia (spec 005).
// Sem I/O: quem chama resolve o projeto do repositório.
import { can, hasAccessToProject, type EffectivePermission } from "../identity/permissions.js";
import { projectsVisibleTo } from "../projects/access.js";
import type { ScopeType } from "./rule.js";

/**
 * Escopo de uma regra ou de um documento com o projeto já resolvido: nulo no escopo `tenant`; o próprio projeto no escopo
 * `project`; o projeto do repositório no escopo `repository` (nulo se o repositório foi desvinculado).
 */
export interface ResolvedScope {
  scopeType: ScopeType;
  scopeId: string | null;
  projectId: string | null;
}

/** O escopo resolvido nasceu com as regras (feature 005); os documentos da 006 usam o mesmo formato. */
export type RuleScope = ResolvedScope;

/** A regra vale para o repositório? Tenant, o projeto do repositório e o próprio repositório. */
export function ruleAppliesToRepository(
  rule: Pick<RuleScope, "scopeType" | "scopeId">,
  repository: { id: string; projectId: string },
): boolean {
  if (rule.scopeType === "tenant") return true;
  if (rule.scopeType === "project") return rule.scopeId === repository.projectId;
  return rule.scopeId === repository.id;
}

/**
 * Duas regras podem valer juntas para um mesmo repositório? É o conjunto que a checagem de consistência
 * compara: tenant × qualquer uma; projeto × o próprio projeto e os repositórios dele; repositório × ele mesmo.
 */
export function rulesCanApplyTogether(a: RuleScope, b: RuleScope): boolean {
  if (a.scopeType === "tenant" || b.scopeType === "tenant") return true;
  if (a.scopeType === "repository" && b.scopeType === "repository") return a.scopeId === b.scopeId;
  return a.projectId !== null && a.projectId === b.projectId;
}

/**
 * `rules.manage` no escopo da regra: no tenant inteiro para qualquer regra; restrito a um projeto, só as
 * regras desse projeto e dos repositórios dele.
 */
export function canManageRuleScope(
  permissions: readonly EffectivePermission[],
  scope: RuleScope,
): boolean {
  return can(permissions, "rules.manage", scope.projectId);
}

/** Regra de tenant é lida por qualquer usuário; de projeto e repositório, por quem enxerga o projeto. */
export function canReadRuleScope(
  permissions: readonly EffectivePermission[],
  scope: RuleScope,
): boolean {
  if (scope.scopeType === "tenant") return true;
  if (scope.projectId === null) return projectsVisibleTo(permissions) === null;
  return hasAccessToProject(permissions, scope.projectId);
}
