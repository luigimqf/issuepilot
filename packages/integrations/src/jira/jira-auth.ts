// OAuth 2.0 (3LO) da Atlassian: https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/
// O refresh token é rotativo: cada refresh devolve um novo e o anterior deixa de valer (a API renova com a
// linha da integração travada).
import type {
  IssueTrackerAuthProvider,
  IssueTrackerSite,
  OAuthTokens,
} from "../auth/integration-auth-provider.js";
import { IntegrationError } from "../errors.js";
import { HttpClient, parseJson, type HttpOptions } from "../http.js";
import { JIRA_REQUIRED_SCOPES } from "../required-access.js";

export const ATLASSIAN_AUTH_URL = "https://auth.atlassian.com";
export const ATLASSIAN_API_URL = "https://api.atlassian.com";

export interface JiraAuthConfig extends HttpOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  now?: () => Date;
}

export interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

interface AccessibleResource {
  id?: string;
  url?: string;
  name?: string;
  scopes?: string[];
}

/** Falha cedo, com o nome da variável que falta. */
export function requireJiraAuthConfig(config: JiraAuthConfig): void {
  for (const [name, value] of [
    ["JIRA_OAUTH_CLIENT_ID", config.clientId],
    ["JIRA_OAUTH_CLIENT_SECRET", config.clientSecret],
    ["JIRA_OAUTH_REDIRECT_URI", config.redirectUri],
  ] as const) {
    if (!value) throw new Error(`${name} não definido.`);
  }
}

export function atlassianAuthorizeUrl(
  config: JiraAuthConfig,
  scope: string,
  state: string,
): string {
  const url = new URL("/authorize", ATLASSIAN_AUTH_URL);
  url.search = new URLSearchParams({
    audience: "api.atlassian.com",
    client_id: config.clientId,
    scope,
    redirect_uri: config.redirectUri,
    state,
    response_type: "code",
    prompt: "consent",
  }).toString();
  return url.toString();
}

/** `POST /oauth/token`; quem chama confere os campos de que precisa. */
export async function requestAtlassianToken(
  http: HttpClient,
  config: JiraAuthConfig,
  grant: Record<string, string>,
): Promise<TokenResponse | undefined> {
  const response = await http.raw(`${ATLASSIAN_AUTH_URL}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      ...grant,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
  });
  if (!response.ok) {
    // Code ou refresh token recusado (expirado, já usado, acesso revogado): é preciso autorizar de novo.
    // A Atlassian responde 400/401/403 com `invalid_grant` conforme o caso.
    if ([400, 401, 403].includes(response.status)) {
      throw new IntegrationError("revoked", `Jira recusou o token (${response.status}).`);
    }
    throw http.failure(response);
  }
  return parseJson<TokenResponse>(response, "Jira");
}

export class JiraAuthProvider implements IssueTrackerAuthProvider {
  readonly requiredScopes = JIRA_REQUIRED_SCOPES;
  private readonly http: HttpClient;
  private readonly now: () => Date;

  constructor(private readonly config: JiraAuthConfig) {
    requireJiraAuthConfig(config);
    this.http = new HttpClient("Jira", config);
    this.now = config.now ?? (() => new Date());
  }

  authorizationUrl(state: string): string {
    // `offline_access` traz o refresh token; não é conferido depois (não é escopo do Jira).
    const scope = [...JIRA_REQUIRED_SCOPES, "offline_access"].join(" ");
    return atlassianAuthorizeUrl(this.config, scope, state);
  }

  async exchangeCode(code: string): Promise<{ tokens: OAuthTokens; sites: IssueTrackerSite[] }> {
    const tokens = await this.token({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.config.redirectUri,
    });
    return { tokens, sites: await this.sites(tokens.accessToken) };
  }

  async refresh(refreshToken: string): Promise<OAuthTokens> {
    return this.token({ grant_type: "refresh_token", refresh_token: refreshToken });
  }

  private async token(grant: Record<string, string>): Promise<OAuthTokens> {
    const body = await requestAtlassianToken(this.http, this.config, grant);
    if (!body?.access_token || !body.refresh_token || typeof body.expires_in !== "number") {
      throw new IntegrationError("invalid_response", "Jira não devolveu os tokens esperados.");
    }
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAt: new Date(this.now().getTime() + body.expires_in * 1000),
      scopes: (body.scope ?? "").split(/\s+/).filter(Boolean),
    };
  }

  /**
   * Sites do Jira autorizados. A lista traz todos os sites que a pessoa já autorizou para o app (não só o
   * escolhido neste consentimento, e sem ordem garantida): quem escolhe é a API, com a regra do domínio.
   */
  private async sites(accessToken: string): Promise<IssueTrackerSite[]> {
    const resources = await this.http.json<AccessibleResource[]>(
      `${ATLASSIAN_API_URL}/oauth/token/accessible-resources`,
      { headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" } },
    );
    const sites = (Array.isArray(resources) ? resources : [])
      .filter((r) => r.id && r.url && r.scopes?.some((s) => s.endsWith(":jira-work")))
      .map((r) => ({ id: r.id!, url: r.url!, name: r.name ?? new URL(r.url!).hostname }));
    if (sites.length === 0) {
      throw new IntegrationError("forbidden", "Nenhum site do Jira foi autorizado.");
    }
    return sites;
  }
}
