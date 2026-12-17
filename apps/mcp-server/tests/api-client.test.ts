// Cliente da API e configuração do MCP server (feature 007).
import { describe, expect, it } from "vitest";
import { ApiClient, ApiRequestError, ApiUnavailableError } from "../src/api-client.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { errorText, MESSAGES } from "../src/messages.js";

const API_URL = "https://app.exemplo.test/api";
const TOKEN = `ipcli_${"t".repeat(43)}`;

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(reply: (seen: Seen) => Response | Promise<Response>) {
  const calls: Seen[] = [];
  const impl: typeof fetch = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
    const seen: Seen = {
      url: String(input),
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(seen);
    return reply(seen);
  };
  return { calls, impl };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

describe("configuração", () => {
  const base = { MCP_API_URL: API_URL };

  it("lê a URL da API (sem barra final), o cofre e as pastas", () => {
    const config = loadConfig({
      MCP_API_URL: `${API_URL}/`,
      ISSUE_PILOT_TOKEN_STORE: "file",
      ISSUE_PILOT_CONFIG_DIR: "/tmp/ip",
      CLAUDE_PROJECT_DIR: "/repos/payments",
    });
    expect(config).toMatchObject({
      apiUrl: API_URL,
      tokenStore: "file",
      configDir: "/tmp/ip",
      projectDir: "/repos/payments",
    });
  });

  it("padrões: cofre do sistema, pasta ~/.issue-pilot e a pasta atual como projeto", () => {
    const config = loadConfig(base);
    expect(config.tokenStore).toBe("keychain");
    expect(config.configDir.replaceAll("\\", "/")).toMatch(/\/\.issue-pilot$/);
    expect(config.projectDir).toBe(process.cwd());
  });

  it("sem MCP_API_URL, com URL inválida ou cofre desconhecido: erro de configuração", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    // O osv.dev simulado é só dos testes.
    const osv = { MCP_API_URL: "https://app.exemplo.test/api", OSV_API_URL: "http://127.0.0.1:1" };
    expect(() => loadConfig({ ...osv, NODE_ENV: "production" })).toThrow(ConfigError);
    expect(loadConfig({ ...osv, NODE_ENV: "test" }).osvUrl).toBe("http://127.0.0.1:1");
    expect(() => loadConfig({ MCP_API_URL: "app.exemplo.test" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, ISSUE_PILOT_TOKEN_STORE: "nuvem" })).toThrow(ConfigError);
  });

  it("o token só trafega por HTTPS; HTTP só para a própria máquina", () => {
    expect(() => loadConfig({ MCP_API_URL: "http://app.exemplo.test/api" })).toThrow(ConfigError);
    for (const local of ["http://localhost:3000/api", "http://127.0.0.1:3101/api"]) {
      expect(loadConfig({ MCP_API_URL: local }).apiUrl).toBe(local);
    }
  });
});

describe("ApiClient", () => {
  it("manda o token, o agente, a query e o corpo; devolve o JSON", async () => {
    const { calls, impl } = fakeFetch(() => json(200, { data: [1] }));
    const api = new ApiClient(API_URL, impl);
    const result = await api.request<{ data: number[] }>("POST", "/knowledge/search", {
      token: TOKEN,
      agent: "spec-writer",
      query: { page: 2, vazio: undefined },
      body: { query: "logs" },
    });
    expect(result).toEqual({ data: [1] });
    expect(calls[0]).toMatchObject({
      url: `${API_URL}/knowledge/search?page=2`,
      method: "POST",
      body: { query: "logs" },
    });
    expect(calls[0]!.headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
      "x-issue-pilot-agent": "spec-writer",
      "content-type": "application/json",
    });
  });

  it("sem token e sem agente não manda os headers; 204 devolve nulo", async () => {
    const { calls, impl } = fakeFetch(() => new Response(null, { status: 204 }));
    const api = new ApiClient(API_URL, impl);
    expect(await api.request("DELETE", "/cli/tokens/1")).toBeNull();
    expect(calls[0]!.headers).not.toHaveProperty("authorization");
    expect(calls[0]!.headers).not.toHaveProperty("x-issue-pilot-agent");
  });

  it("erro da API vira ApiRequestError com status, código, mensagem e Retry-After", async () => {
    const { impl } = fakeFetch(() =>
      json(429, { code: "RATE_LIMITED", message: "Muitas buscas." }, { "retry-after": "17" }),
    );
    const error = await new ApiClient(API_URL, impl).request("GET", "/me").catch((e) => e);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      apiMessage: "Muitas buscas.",
      retryAfterSeconds: 17,
    });
    // A mensagem do erro não leva dados da requisição (vai para o stderr em caso de falha).
    expect(String((error as Error).message)).not.toContain(TOKEN);
  });

  it("resposta de erro que não é JSON: código genérico pelo status", async () => {
    const { impl } = fakeFetch(() => new Response("<html>502</html>", { status: 502 }));
    const error = await new ApiClient(API_URL, impl).request("GET", "/me").catch((e) => e);
    expect(error).toMatchObject({ status: 502, code: "INTERNAL_ERROR" });
  });

  it("falha de rede vira ApiUnavailableError, sem o token na mensagem", async () => {
    const impl: typeof fetch = async () => {
      throw new TypeError(`fetch failed: Bearer ${TOKEN}`);
    };
    const error = await new ApiClient(API_URL, impl)
      .request("GET", "/me", { token: TOKEN })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ApiUnavailableError);
    expect(String((error as Error).message)).not.toContain(TOKEN);
  });
});

describe("texto do CLI para cada erro da API", () => {
  const apiError = (status: number, code: string, message = "Mensagem da API.") =>
    new ApiRequestError(status, code, message);

  it.each([
    [apiError(401, "UNAUTHORIZED"), "Você não está conectado. Rode /issue-pilot:login."],
    [apiError(401, "TOKEN_REVOKED"), "Sua sessão foi encerrada. Rode /issue-pilot:login."],
    [apiError(401, "TOKEN_EXPIRED"), "Sua sessão expirou. Rode /issue-pilot:login."],
    [
      apiError(403, "TENANT_SUSPENDED"),
      "O acesso da empresa ao Issue-Pilot está suspenso. Fale com o administrador.",
    ],
  ])("%o", (error, text) => {
    expect(errorText(error, "read")).toBe(text);
    expect(errorText(error, "pipeline")).toBe(text);
  });

  it("403 numa ferramenta de pipeline: o papel não permite; nas de leitura, a mensagem da API", () => {
    const error = apiError(403, "FORBIDDEN", "Você não tem permissão para esta ação.");
    expect(errorText(error, "pipeline")).toBe(
      "Seu papel não permite executar a pipeline neste projeto.",
    );
    expect(errorText(error, "read")).toBe("Você não tem permissão para esta ação.");
  });

  it("os demais erros da API saem com a mensagem dela (pt-BR, pronta para exibir)", () => {
    expect(errorText(apiError(429, "RATE_LIMITED", "Muitas buscas em pouco tempo."), "read")).toBe(
      "Muitas buscas em pouco tempo.",
    );
    expect(
      errorText(apiError(503, "SERVICE_UNAVAILABLE", "A busca está indisponível."), "read"),
    ).toBe("A busca está indisponível.");
  });

  it("API fora do ar e erro inesperado têm texto próprio, sem detalhes internos", () => {
    expect(errorText(new ApiUnavailableError(), "read")).toBe(MESSAGES.apiUnavailable);
    expect(errorText(new Error("ECONNRESET at socket 10.0.0.3"), "read")).toBe(MESSAGES.unexpected);
  });
});
