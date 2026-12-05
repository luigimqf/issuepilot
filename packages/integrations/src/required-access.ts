// O que o issue-pilot precisa de cada fornecedor (spec 002 › Escopo). Fixo no código, não em variável.

/** Escopos clássicos do Jira conferidos depois da conexão (`offline_access` vai na URL, para o refresh token). */
export const JIRA_REQUIRED_SCOPES = [
  "read:jira-work",
  "write:jira-work",
  "read:jira-user",
  "manage:jira-webhook",
] as const;

/** Permissões do GitHub App, como `recurso:nível`. */
export const GITHUB_REQUIRED_PERMISSIONS = [
  "contents:write",
  "pull_requests:write",
  "metadata:read",
] as const;
