// GitHub App: JWT do app (RS256) e tokens de instalação. O token de instalação vale 1 hora, fica só em
// memória (nunca gravado) e é renovado 5 minutos antes de expirar.
// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app
import { createPrivateKey, type KeyObject } from "node:crypto";
import { SignJWT } from "jose";
import { IntegrationError } from "../errors.js";
import { HttpClient, type HttpOptions } from "../http.js";

export const GITHUB_API_URL = "https://api.github.com";
export const GITHUB_URL = "https://github.com";

const API_HEADERS = {
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  // A API do GitHub exige User-Agent.
  "user-agent": "issue-pilot",
};

const TOKEN_MARGIN_MS = 5 * 60 * 1000;

export interface GithubAppConfig extends HttpOptions {
  appId: string;
  /** PEM (PKCS#1 ou PKCS#8). Aceita `\n` literais, como vem de uma variável de ambiente numa linha só. */
  privateKey: string;
  now?: () => Date;
}

export class GithubApp {
  readonly http: HttpClient;
  private readonly key: KeyObject;
  private readonly now: () => Date;
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(private readonly config: GithubAppConfig) {
    if (!config.appId) throw new Error("GITHUB_APP_ID não definido.");
    if (!config.privateKey) throw new Error("GITHUB_APP_PRIVATE_KEY não definido.");
    try {
      this.key = createPrivateKey(config.privateKey.replace(/\\n/g, "\n"));
    } catch {
      throw new Error(
        "GITHUB_APP_PRIVATE_KEY inválida: use o .pem do app (quebras de linha como \\n).",
      );
    }
    this.http = new HttpClient("GitHub", config);
    this.now = config.now ?? (() => new Date());
  }

  /** JWT do app: vale 9 minutos (o GitHub aceita até 10) e começa 60 s antes, contra relógio adiantado. */
  async appJwt(): Promise<string> {
    const nowSeconds = Math.floor(this.now().getTime() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(this.config.appId)
      .setIssuedAt(nowSeconds - 60)
      .setExpirationTime(nowSeconds + 9 * 60)
      .sign(this.key);
  }

  headers(token: string, scheme: "Bearer" | "token" = "Bearer"): Record<string, string> {
    return { ...API_HEADERS, authorization: `${scheme} ${token}` };
  }

  /** Chamada à API como o app (JWT). */
  async asApp<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.http.json<T>(`${GITHUB_API_URL}${path}`, {
      method,
      headers: {
        ...this.headers(await this.appJwt()),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async installationToken(installationId: string): Promise<string> {
    const cached = this.tokens.get(installationId);
    if (cached && cached.expiresAt - TOKEN_MARGIN_MS > this.now().getTime()) return cached.token;
    let result: { token?: string; expires_at?: string };
    try {
      result = await this.asApp(
        "POST",
        `/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      );
    } catch (error) {
      // Instalação removida ou suspensa: o acesso acabou.
      if (error instanceof IntegrationError && ["not_found", "forbidden"].includes(error.code)) {
        throw new IntegrationError("revoked", "A instalação do GitHub App não está mais ativa.", {
          cause: error,
        });
      }
      throw error;
    }
    if (!result?.token || !result.expires_at) {
      throw new IntegrationError("invalid_response", "GitHub não devolveu o token de instalação.");
    }
    const expiresAt = new Date(result.expires_at).getTime();
    this.tokens.set(installationId, { token: result.token, expiresAt });
    return result.token;
  }

  forget(installationId: string): void {
    this.tokens.delete(installationId);
  }
}
