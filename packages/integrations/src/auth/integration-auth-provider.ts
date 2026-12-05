// Fluxo de conexão de cada fornecedor. Os dois fluxos são diferentes (OAuth 3LO no Jira; instalação de
// GitHub App com autorização do usuário no GitHub), por isso há uma interface por fornecedor.
// O `state` é criado e conferido pela API; aqui ele só viaja na URL.

export interface OAuthTokens {
  accessToken: string;
  /** Rotativo na Atlassian: cada refresh devolve um novo e invalida o anterior. */
  refreshToken: string;
  expiresAt: Date;
  scopes: string[];
}

export interface IssueTrackerSite {
  /** Jira: `cloudId`. */
  id: string;
  url: string;
  name: string;
}

export interface IssueTrackerAuthProvider {
  readonly requiredScopes: readonly string[];
  authorizationUrl(state: string): string;
  /**
   * Troca o `code` pelos tokens e lista os sites do Jira que a conta autorizou para o app (a Atlassian
   * devolve todos os já autorizados, não só o escolhido agora; a API escolhe com `chooseIssueTrackerSite`).
   * `IntegrationError("forbidden")` se nenhum site do Jira foi autorizado.
   */
  exchangeCode(code: string): Promise<{ tokens: OAuthTokens; sites: IssueTrackerSite[] }>;
  /** `IntegrationError("revoked")` se o refresh token foi recusado. */
  refresh(refreshToken: string): Promise<OAuthTokens>;
}

export interface GitInstallation {
  id: string;
  /** Login da organização (ou usuário) onde o app foi instalado. */
  accountLogin: string;
  accountType: "Organization" | "User";
  /** Permissões concedidas como `recurso:nível` (`contents:write` também conta como `contents:read`). */
  grantedPermissions: string[];
}

export interface GitAuthProvider {
  readonly requiredPermissions: readonly string[];
  installUrl(state: string): string;
  /**
   * Troca o `code` do usuário e confere que a instalação está entre as que ele administra.
   * `IntegrationError("not_installation_owner")` se não estiver.
   */
  verifyInstallationOwner(code: string, installationId: string): Promise<void>;
  getInstallation(installationId: string): Promise<GitInstallation>;
  /** Desinstala o app da conta (desconectar). */
  uninstall(installationId: string): Promise<void>;
}
