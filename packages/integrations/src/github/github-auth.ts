// Instalação do GitHub App com "Request user authorization (OAuth) during installation": o GitHub volta ao
// Callback URL com `code`, `installation_id` e `setup_action`. A posse é conferida com o token do usuário em
// `/user/installations` (sem isso, qualquer um poderia ligar a instalação de outra organização ao seu tenant).
import type { GitAuthProvider, GitInstallation } from "../auth/integration-auth-provider.js";
import { IntegrationError } from "../errors.js";
import { parseJson } from "../http.js";
import { GITHUB_REQUIRED_PERMISSIONS } from "../required-access.js";
import { GITHUB_API_URL, GITHUB_URL, type GithubApp } from "./github-app.js";

export interface GithubAuthConfig {
  slug: string;
  clientId: string;
  clientSecret: string;
}

interface InstallationResponse {
  id?: number;
  account?: { login?: string; type?: string } | null;
  permissions?: Record<string, string>;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 10;

/** `{ contents: "write" }` → `["contents:write", "contents:read"]` (write também dá leitura). */
export function flattenPermissions(permissions: Record<string, string> = {}): string[] {
  return Object.entries(permissions).flatMap(([resource, level]) =>
    level === "write" || level === "admin"
      ? [
          `${resource}:${level}`,
          ...(level === "admin" ? [`${resource}:write`] : []),
          `${resource}:read`,
        ]
      : [`${resource}:${level}`],
  );
}

export class GithubAuthProvider implements GitAuthProvider {
  readonly requiredPermissions = GITHUB_REQUIRED_PERMISSIONS;

  constructor(
    private readonly app: GithubApp,
    private readonly config: GithubAuthConfig,
  ) {
    for (const [name, value] of [
      ["GITHUB_APP_SLUG", config.slug],
      ["GITHUB_APP_CLIENT_ID", config.clientId],
      ["GITHUB_APP_CLIENT_SECRET", config.clientSecret],
    ] as const) {
      if (!value) throw new Error(`${name} não definido.`);
    }
  }

  installUrl(state: string): string {
    const url = new URL(
      `/apps/${encodeURIComponent(this.config.slug)}/installations/new`,
      GITHUB_URL,
    );
    url.searchParams.set("state", state);
    return url.toString();
  }

  async verifyInstallationOwner(code: string, installationId: string): Promise<void> {
    const userToken = await this.userToken(code);
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = await this.app.http.json<{ installations?: InstallationResponse[] }>(
        `${GITHUB_API_URL}/user/installations?per_page=${PAGE_SIZE}&page=${page}`,
        { headers: this.app.headers(userToken) },
      );
      const installations = result?.installations ?? [];
      if (installations.some((i) => String(i.id) === installationId)) return;
      if (installations.length < PAGE_SIZE) break;
    }
    throw new IntegrationError(
      "not_installation_owner",
      "A instalação não está entre as do usuário.",
    );
  }

  async getInstallation(installationId: string): Promise<GitInstallation> {
    const installation = await this.app.asApp<InstallationResponse>(
      "GET",
      `/app/installations/${encodeURIComponent(installationId)}`,
    );
    if (!installation?.id || !installation.account?.login) {
      throw new IntegrationError("invalid_response", "GitHub devolveu uma instalação incompleta.");
    }
    return {
      id: String(installation.id),
      accountLogin: installation.account.login,
      accountType: installation.account.type === "User" ? "User" : "Organization",
      grantedPermissions: flattenPermissions(installation.permissions),
    };
  }

  async uninstall(installationId: string): Promise<void> {
    await this.app.asApp("DELETE", `/app/installations/${encodeURIComponent(installationId)}`);
    this.app.forget(installationId);
  }

  /** Troca o `code` pelo token do usuário (usado só para conferir a posse; não é gravado). */
  private async userToken(code: string): Promise<string> {
    const response = await this.app.http.raw(`${GITHUB_URL}/login/oauth/access_token`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "issue-pilot",
      },
      body: JSON.stringify({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        code,
      }),
    });
    if (!response.ok) throw this.app.http.failure(response);
    // O GitHub responde 200 com `error` quando o code é inválido ou expirou.
    const body = await parseJson<{ access_token?: string; error?: string }>(response, "GitHub");
    if (!body?.access_token) {
      throw new IntegrationError("revoked", "GitHub recusou o código de autorização.");
    }
    return body.access_token;
  }
}
