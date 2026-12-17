// Cliente HTTP da API do issue-pilot: o MCP server só fala com o backend por aqui, com o token do dev.
import { AGENT_HEADER, errorSchema, type AgentName } from "@issue-pilot/contracts";

const TIMEOUT_MS = 30_000;

/** Resposta de erro da API (formato `Error` do contrato). A mensagem da API já vem em pt-BR. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly apiMessage: string,
    readonly retryAfterSeconds?: number,
    /** O corpo do erro (ex. `conflicts` do 422 `RULE_CONFLICT`). Nunca vai para log. */
    readonly body?: unknown,
  ) {
    // Sem dados da requisição: esta mensagem pode ir para o stderr.
    super(`A API respondeu ${status} (${code}).`);
    this.name = "ApiRequestError";
  }
}

/** A API não respondeu (rede, DNS, tempo esgotado). */
export class ApiUnavailableError extends Error {
  constructor() {
    super("A API não respondeu.");
    this.name = "ApiUnavailableError";
  }
}

export interface RequestOptions {
  token?: string;
  /** Agente do plugin que pediu a chamada (header `X-Issue-Pilot-Agent`). */
  agent?: AgentName;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

export class ApiClient {
  constructor(
    private readonly apiUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs: number = TIMEOUT_MS,
  ) {}

  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(`${this.apiUrl}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = { accept: "application/json" };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.agent) headers[AGENT_HEADER] = options.agent;
    if (options.body !== undefined) headers["content-type"] = "application/json";

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // A causa não é repassada: mensagens de erro de rede podem repetir a requisição.
      throw new ApiUnavailableError();
    }

    const text = await response.text();
    if (response.ok) return (text ? JSON.parse(text) : null) as T;

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    const error = errorSchema.safeParse(parsed);
    const retryAfter = Number(response.headers.get("retry-after"));
    throw new ApiRequestError(
      response.status,
      error.success ? error.data.code : "INTERNAL_ERROR",
      error.success ? error.data.message : "",
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
      parsed,
    );
  }
}
