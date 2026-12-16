// Login na Atlassian para vincular a conta do próprio usuário (feature 016, ADR-0016). Usa o mesmo app OAuth e a
// mesma URL de volta da conexão do tenant, mas pede só `read:me`: sem `offline_access` não há refresh token, e o
// access token não é guardado. Conferido com a Atlassian real: este consentimento não altera o da integração.
import type { ExternalAccount, UserAccountLinker } from "../auth/user-account-linker.js";
import { IntegrationError } from "../errors.js";
import { HttpClient } from "../http.js";
import {
  ATLASSIAN_API_URL,
  atlassianAuthorizeUrl,
  requestAtlassianToken,
  requireJiraAuthConfig,
  type JiraAuthConfig,
} from "./jira-auth.js";

export const JIRA_ACCOUNT_LINK_SCOPE = "read:me";

export class JiraAccountLinker implements UserAccountLinker {
  private readonly http: HttpClient;

  constructor(private readonly config: JiraAuthConfig) {
    requireJiraAuthConfig(config);
    this.http = new HttpClient("Atlassian", config);
  }

  authorizationUrl(state: string): string {
    return atlassianAuthorizeUrl(this.config, JIRA_ACCOUNT_LINK_SCOPE, state);
  }

  async identify(code: string): Promise<ExternalAccount> {
    const token = await requestAtlassianToken(this.http, this.config, {
      grant_type: "authorization_code",
      code,
      redirect_uri: this.config.redirectUri,
    });
    if (!token?.access_token) {
      throw new IntegrationError("invalid_response", "Atlassian não devolveu o token esperado.");
    }
    const me = await this.http.json<{ account_id?: string; name?: string }>(
      `${ATLASSIAN_API_URL}/me`,
      { headers: { authorization: `Bearer ${token.access_token}`, accept: "application/json" } },
    );
    if (!me?.account_id) {
      throw new IntegrationError("invalid_response", "Atlassian não devolveu a conta.");
    }
    return { accountId: me.account_id, displayName: me.name || me.account_id };
  }
}
