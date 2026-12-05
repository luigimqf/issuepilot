import { describe, expect, it } from "vitest";
import { isIntegrationError, JiraAuthProvider, type FetchLike } from "../src/index.js";

const NOW = new Date("2026-12-04T12:00:00Z");
const config = {
  clientId: "client-id",
  clientSecret: "client-secret",
  redirectUri: "https://exemplo.test/api/integrations/jira/oauth/callback",
  now: () => NOW,
};

interface Call {
  url: string;
  init?: RequestInit;
}

/** `fetch` falso: responde por URL com respostas gravadas e guarda as chamadas. */
function fakeFetch(routes: Record<string, () => Response>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const route = routes[url];
      if (!route) throw new Error(`rota não prevista: ${url}`);
      return route();
    },
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const TOKEN_URL = "https://auth.atlassian.com/oauth/token";
const RESOURCES_URL = "https://api.atlassian.com/oauth/token/accessible-resources";

// Formato das respostas conforme a documentação do OAuth 2.0 (3LO) da Atlassian.
const tokenOk = (scope: string) =>
  json(200, {
    access_token: "at-1",
    refresh_token: "rt-1",
    expires_in: 3600,
    scope,
    token_type: "Bearer",
  });
const ALL_SCOPES =
  "read:jira-work write:jira-work read:jira-user manage:jira-webhook offline_access";
const resources = () =>
  json(200, [
    {
      id: "1324a887-45db-1bf4-1e99-ef0ff456d421",
      url: "https://acme.atlassian.net",
      name: "acme",
      scopes: ["read:jira-work", "write:jira-work", "read:jira-user", "manage:jira-webhook"],
      avatarUrl: "https://site-admin-avatar-cdn.prod.public.atl-paas.net/avatars/240/flag.png",
    },
  ]);

const errorCode = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  return isIntegrationError(error) ? error.code : error;
};

describe("JiraAuthProvider", () => {
  it("URL de autorização: audience, escopos com offline_access, state, prompt=consent", () => {
    const url = new URL(new JiraAuthProvider(config).authorizationUrl("st-1"));
    expect(`${url.origin}${url.pathname}`).toBe("https://auth.atlassian.com/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      audience: "api.atlassian.com",
      client_id: "client-id",
      scope: ALL_SCOPES,
      redirect_uri: config.redirectUri,
      state: "st-1",
      response_type: "code",
      prompt: "consent",
    });
  });

  it("troca o code: tokens, validade, escopos concedidos e os sites do Jira", async () => {
    const { fetch, calls } = fakeFetch({
      [TOKEN_URL]: () => tokenOk(ALL_SCOPES),
      [RESOURCES_URL]: resources,
    });
    const result = await new JiraAuthProvider({ ...config, fetch }).exchangeCode("code-1");
    expect(result).toEqual({
      tokens: {
        accessToken: "at-1",
        refreshToken: "rt-1",
        expiresAt: new Date("2026-12-04T13:00:00Z"),
        scopes: ALL_SCOPES.split(" "),
      },
      sites: [
        {
          id: "1324a887-45db-1bf4-1e99-ef0ff456d421",
          url: "https://acme.atlassian.net",
          name: "acme",
        },
      ],
    });
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: config.redirectUri,
      client_id: "client-id",
      client_secret: "client-secret",
    });
    expect(new Headers(calls[1]!.init!.headers).get("authorization")).toBe("Bearer at-1");
  });

  it("escopo faltando chega na lista de concedidos (a API compara com os exigidos)", async () => {
    const { fetch } = fakeFetch({
      [TOKEN_URL]: () => tokenOk("read:jira-work write:jira-work read:jira-user offline_access"),
      [RESOURCES_URL]: resources,
    });
    const { tokens } = await new JiraAuthProvider({ ...config, fetch }).exchangeCode("c");
    expect(tokens.scopes).not.toContain("manage:jira-webhook");
  });

  it("code recusado (access_denied/invalid_grant) é revoked; o cancelamento na tela chega como error no callback", async () => {
    const { fetch } = fakeFetch({
      [TOKEN_URL]: () => json(403, { error: "access_denied", error_description: "Unauthorized" }),
    });
    expect(await errorCode(new JiraAuthProvider({ ...config, fetch }).exchangeCode("c"))).toBe(
      "revoked",
    );
  });

  it("vários sites autorizados: devolve todos os que têm Jira (a API escolhe)", async () => {
    const { fetch } = fakeFetch({
      [TOKEN_URL]: () => tokenOk(ALL_SCOPES),
      [RESOURCES_URL]: () =>
        json(200, [
          {
            id: "c-1",
            url: "https://acme.atlassian.net",
            name: "acme",
            scopes: ["read:jira-work"],
          },
          {
            id: "c-conf",
            url: "https://wiki.atlassian.net",
            name: "wiki",
            scopes: ["read:confluence-content.all"],
          },
          { id: "c-2", url: "https://beta.atlassian.net", scopes: ["write:jira-work"] },
        ]),
    });
    const { sites } = await new JiraAuthProvider({ ...config, fetch }).exchangeCode("c");
    expect(sites).toEqual([
      { id: "c-1", url: "https://acme.atlassian.net", name: "acme" },
      { id: "c-2", url: "https://beta.atlassian.net", name: "beta.atlassian.net" },
    ]);
  });

  it("nenhum site do Jira autorizado", async () => {
    const { fetch } = fakeFetch({
      [TOKEN_URL]: () => tokenOk(ALL_SCOPES),
      [RESOURCES_URL]: () => json(200, []),
    });
    expect(await errorCode(new JiraAuthProvider({ ...config, fetch }).exchangeCode("c"))).toBe(
      "forbidden",
    );
  });

  it("refresh rotativo: envia o refresh token e devolve o novo par", async () => {
    const { fetch, calls } = fakeFetch({
      [TOKEN_URL]: () =>
        json(200, {
          access_token: "at-2",
          refresh_token: "rt-2",
          expires_in: 3600,
          scope: ALL_SCOPES,
        }),
    });
    const tokens = await new JiraAuthProvider({ ...config, fetch }).refresh("rt-1");
    expect(tokens).toMatchObject({ accessToken: "at-2", refreshToken: "rt-2" });
    expect(JSON.parse(String(calls[0]!.init!.body))).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "rt-1",
    });
  });

  it("refresh com 401 ou 403 (token revogado ou já usado) é revoked", async () => {
    for (const status of [401, 403]) {
      const { fetch } = fakeFetch({
        [TOKEN_URL]: () =>
          json(status, {
            error: "invalid_grant",
            error_description: "Unknown or invalid refresh token.",
          }),
      });
      expect(await errorCode(new JiraAuthProvider({ ...config, fetch }).refresh("rt-1"))).toBe(
        "revoked",
      );
    }
  });

  it("fora do ar, 5xx e resposta sem tokens", async () => {
    const down: FetchLike = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await errorCode(new JiraAuthProvider({ ...config, fetch: down }).refresh("rt"))).toBe(
      "unavailable",
    );
    const { fetch: five } = fakeFetch({ [TOKEN_URL]: () => json(503, {}) });
    expect(await errorCode(new JiraAuthProvider({ ...config, fetch: five }).refresh("rt"))).toBe(
      "unavailable",
    );
    const { fetch: empty } = fakeFetch({ [TOKEN_URL]: () => json(200, { token_type: "Bearer" }) });
    expect(await errorCode(new JiraAuthProvider({ ...config, fetch: empty }).refresh("rt"))).toBe(
      "invalid_response",
    );
  });

  it("a mensagem do erro não traz o corpo da resposta nem segredos", async () => {
    const { fetch } = fakeFetch({
      [TOKEN_URL]: () => json(500, { echo: "client-secret rt-1" }),
    });
    const error = await new JiraAuthProvider({ ...config, fetch }).refresh("rt-1").catch((e) => e);
    expect(String(error.message)).not.toMatch(/client-secret|rt-1/);
  });

  it("exige client id, secret e redirect", () => {
    expect(() => new JiraAuthProvider({ ...config, clientSecret: "" })).toThrow(
      /JIRA_OAUTH_CLIENT_SECRET/,
    );
  });
});
