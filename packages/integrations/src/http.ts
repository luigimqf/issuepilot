// HTTP dos adapters: `fetch` injetável (os testes passam um falso; nenhum teste chama o fornecedor real) e
// tradução de falhas em `IntegrationError`. O corpo da resposta de erro nunca vai para a mensagem: pode trazer
// dados do cliente ou ecoar o token.
import { IntegrationError, type IntegrationErrorCode } from "./errors.js";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const DEFAULT_TIMEOUT_MS = 10_000;

export interface HttpOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
}

/** Código de erro para um status HTTP de falha (o adapter pode tratar casos específicos antes). */
export function errorCodeForStatus(status: number): IntegrationErrorCode {
  if (status === 401) return "revoked";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "unavailable";
  return "invalid_response";
}

export class HttpClient {
  private readonly fetch: FetchLike;
  private readonly timeoutMs: number;

  constructor(
    private readonly vendor: string,
    options: HttpOptions = {},
  ) {
    this.fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Faz a chamada; falha de rede ou timeout vira `unavailable`. Não olha o status. */
  async raw(url: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await this.fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      throw new IntegrationError("unavailable", `${this.vendor} não respondeu.`, { cause });
    }
  }

  /** Chamada que espera 2xx; devolve o JSON (ou `undefined` sem corpo). */
  async json<T>(url: string, init: RequestInit = {}): Promise<T> {
    const response = await this.raw(url, init);
    if (!response.ok) throw this.failure(response);
    return parseJson<T>(response, this.vendor);
  }

  failure(response: Response): IntegrationError {
    return new IntegrationError(
      errorCodeForStatus(response.status),
      `${this.vendor} respondeu ${response.status}.`,
    );
  }
}

export async function parseJson<T>(response: Response, vendor: string): Promise<T> {
  const text = await response.text();
  if (text === "") return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch (cause) {
    throw new IntegrationError("invalid_response", `${vendor} devolveu JSON inválido.`, { cause });
  }
}
