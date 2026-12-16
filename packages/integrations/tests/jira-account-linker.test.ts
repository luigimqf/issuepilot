// Vínculo da conta do próprio usuário (feature 016, ADR-0016): login só com `read:me` e busca da conta no site.
import { describe, expect, it } from "vitest";
import {
  createIntegrationProviders,
  fakeLinkAccountName,
  isIntegrationError,
  JiraAccountLinker,
  JiraIssueTracker,
  type FetchLike,
} from "../src/index.js";

const config = {
  clientId: "client-id",
  clientSecret: "client-secret",
  redirectUri: "https://exemplo.test/api/integrations/jira/oauth/callback",
};
const TOKEN_URL = "https://auth.atlassian.com/oauth/token";
const ME_URL = "https://api.atlassian.com/me";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeFetch(routes: Record<string, () => Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const route = routes[url];
    if (!route) throw new Error(`rota não prevista: ${url}`);
    return route();
  };
  return { fetch, calls };
}

const errorCode = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  return isIntegrationError(error) ? error.code : error;
};

// Resposta conferida com a Atlassian real na T01: 200, escopo `read:me` e sem `refresh_token`.
const tokenOk = () =>
  json(200, { access_token: "at-user", expires_in: 3600, scope: "read:me", token_type: "Bearer" });
const meOk = () =>
  json(200, {
    account_id: "712020:abc",
    name: "Ana Souza",
    email: "ana@exemplo.com",
    account_status: "active",
    account_type: "atlassian",
  });

describe("JiraAccountLinker", () => {
  it("URL de autorização só com read:me, sem offline_access, na mesma URL de volta das integrações", () => {
    const url = new URL(new JiraAccountLinker(config).authorizationUrl("st-1"));
    expect(`${url.origin}${url.pathname}`).toBe("https://auth.atlassian.com/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      audience: "api.atlassian.com",
      client_id: "client-id",
      scope: "read:me",
      redirect_uri: config.redirectUri,
      state: "st-1",
      response_type: "code",
      prompt: "consent",
    });
  });

  it("identifica a conta sem exigir refresh token e devolve só o id e o nome", async () => {
    const { fetch, calls } = fakeFetch({ [TOKEN_URL]: tokenOk, [ME_URL]: meOk });
    const account = await new JiraAccountLinker({ ...config, fetch }).identify("code-1");
    expect(account).toEqual({ accountId: "712020:abc", displayName: "Ana Souza" });
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: config.redirectUri,
      client_id: "client-id",
      client_secret: "client-secret",
    });
    expect(new Headers(calls[1]!.init!.headers).get("authorization")).toBe("Bearer at-user");
  });

  it.each([
    ["code recusado", { [TOKEN_URL]: () => json(403, { error: "invalid_grant" }) }, "revoked"],
    ["token ausente", { [TOKEN_URL]: () => json(200, { scope: "read:me" }) }, "invalid_response"],
    [
      "/me sem account_id",
      { [TOKEN_URL]: tokenOk, [ME_URL]: () => json(200, { name: "Ana" }) },
      "invalid_response",
    ],
    ["/me fora do ar", { [TOKEN_URL]: tokenOk, [ME_URL]: () => json(503, {}) }, "unavailable"],
  ])("%s", async (_label, routes, code) => {
    const { fetch } = fakeFetch(routes);
    expect(await errorCode(new JiraAccountLinker({ ...config, fetch }).identify("c"))).toBe(code);
  });
});

describe("JiraIssueTracker.findUser", () => {
  const USER_URL =
    "https://api.atlassian.com/ex/jira/site-1/rest/api/3/user?accountId=712020%3Aabc";
  const find = (response: () => Response) =>
    new JiraIssueTracker(
      { siteId: "site-1", accessToken: "at-tenant" },
      { fetch: fakeFetch({ [USER_URL]: response }).fetch },
    ).findUser("712020:abc");
  const user = (overrides: object = {}) => ({
    accountId: "712020:abc",
    accountType: "atlassian",
    active: true,
    displayName: "Ana Souza",
    ...overrides,
  });

  it("conta ativa do site", async () => {
    expect(await find(() => json(200, user()))).toEqual({
      accountId: "712020:abc",
      displayName: "Ana Souza",
      email: null,
    });
  });

  it.each([
    ["não existe no site", () => json(404, {})],
    ["inativa", () => json(200, user({ active: false }))],
    ["de app", () => json(200, user({ accountType: "app" }))],
    ["de cliente do portal", () => json(200, user({ accountType: "customer" }))],
  ])("nulo quando a conta é ou está: %s", async (_label, response) => {
    expect(await find(response)).toBeNull();
  });

  it("falha do fornecedor não vira 'não existe'", async () => {
    expect(await errorCode(find(() => json(401, {})))).toBe("revoked");
    expect(await errorCode(find(() => json(503, {})))).toBe("unavailable");
  });
});

describe("fake do vínculo", () => {
  const providers = () =>
    createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" });
  const tracker = (p: ReturnType<typeof providers>) =>
    p.issueTracker.create({ siteId: "fake-cloud-acme", accessToken: "fake-access:ok:1" });

  it("a conta vem do code; a de outro site não existe no site conectado", async () => {
    const p = providers();
    const linker = p.accountLinkers.jira;
    expect(new URL(linker.authorizationUrl("st")).searchParams.get("state")).toBe("st");
    const mine = await linker.identify("fake-link-ok.acc-1");
    expect(mine).toEqual({ accountId: "acc-1", displayName: fakeLinkAccountName("acc-1") });
    expect(await tracker(p).findUser(mine.accountId)).toMatchObject({ accountId: "acc-1" });
    const other = await linker.identify("fake-link-other-site");
    expect(await tracker(p).findUser(other.accountId)).toBeNull();
    expect(await errorCode(linker.identify("fake-link-error"))).toBe("unavailable");
    // Código da conexão do tenant não serve ao vínculo.
    expect(await errorCode(linker.identify("fake-ok"))).toBe("invalid_response");
  });
});
