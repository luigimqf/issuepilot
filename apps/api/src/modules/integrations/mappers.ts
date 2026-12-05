import type { Integration } from "@issue-pilot/contracts";
import type { IntegrationRow, IntegrationView } from "@issue-pilot/db";
import { missingScopes } from "@issue-pilot/domain";
import { GITHUB_REQUIRED_PERMISSIONS, JIRA_REQUIRED_SCOPES } from "@issue-pilot/integrations";

/** O que cada fornecedor precisa (escopos do Jira, permissões do GitHub App). */
export function requiredScopesFor(provider: IntegrationRow["provider"]): readonly string[] {
  return provider === "jira" ? JIRA_REQUIRED_SCOPES : GITHUB_REQUIRED_PERMISSIONS;
}

/** Integração como o contrato a expõe: nunca credenciais nem dados do webhook. */
export function toIntegration(row: IntegrationView): Integration {
  const missing = missingScopes(requiredScopesFor(row.provider), row.grantedScopes);
  return {
    id: row.id,
    kind: row.kind,
    provider: row.provider,
    status: row.status,
    externalAccount: row.externalAccount,
    grantedScopes: row.grantedScopes,
    ...(missing.length > 0 ? { missingScopes: missing } : {}),
    lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
    lastTestError: row.lastTestError,
    connectedAt: row.connectedAt.toISOString(),
    connectedBy: { id: row.connectedBy, name: row.connectedByName },
  };
}
