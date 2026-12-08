// Escopo do documento: para quais repositórios ele vale na busca e quem o lê ou gerencia (spec 006, Q3).
// Sem I/O: quem chama resolve o projeto do repositório. As regras de leitura são as das regras da empresa.
import { can, type EffectivePermission } from "../identity/permissions.js";
import type { ScopeType } from "../rules/rule.js";
import { canReadRuleScope, ruleAppliesToRepository, type ResolvedScope } from "../rules/scope.js";

/** O documento vale para o repositório? Tenant, o projeto do repositório e o próprio repositório. */
export function documentAppliesToRepository(
  document: Pick<ResolvedScope, "scopeType" | "scopeId">,
  repository: { id: string; projectId: string },
): boolean {
  return ruleAppliesToRepository(document, repository);
}

export interface SearchScope {
  scopeType: ScopeType;
  scopeId: string | null;
}

/**
 * Escopos que a busca consulta: sem repositório, só os documentos de tenant; com ele, os de tenant, os do
 * projeto do repositório e os do próprio repositório.
 */
export function searchScopesFor(
  repository: { id: string; projectId: string } | null,
): SearchScope[] {
  const scopes: SearchScope[] = [{ scopeType: "tenant", scopeId: null }];
  if (repository) {
    scopes.push(
      { scopeType: "project", scopeId: repository.projectId },
      { scopeType: "repository", scopeId: repository.id },
    );
  }
  return scopes;
}

/** Documento de tenant é lido por qualquer usuário; de projeto e repositório, por quem enxerga o projeto. */
export function canReadDocumentScope(
  permissions: readonly EffectivePermission[],
  scope: ResolvedScope,
): boolean {
  return canReadRuleScope(permissions, scope);
}

/**
 * `knowledge.upload` no escopo do documento: no tenant inteiro para qualquer documento; restrito a um
 * projeto, só os documentos desse projeto e dos repositórios dele.
 */
export function canManageDocumentScope(
  permissions: readonly EffectivePermission[],
  scope: ResolvedScope,
): boolean {
  return can(permissions, "knowledge.upload", scope.projectId);
}
