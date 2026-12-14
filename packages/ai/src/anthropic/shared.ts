// O que os adapters da Claude API têm em comum: o cliente criado no primeiro uso, o consumo por modelo que
// respondeu e a leitura da saída estruturada depois de conferir o `stop_reason`. O SDK da Anthropic só é
// importado nesta pasta.
import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaMessage,
  BetaUsage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { AiOutputError, type AiUsage } from "../usage.js";

export const ANTHROPIC_PROVIDER = "anthropic";
/** Usado quando `ANTHROPIC_MODEL` não está definido; o mesmo do .env.example. */
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";
/**
 * Fallback no servidor quando o modelo pedido recusa por política: o próprio pedido roda no modelo de
 * fallback padrão, na mesma chamada. Cada modelo que respondeu vira uma linha de consumo.
 */
export const SERVER_SIDE_FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Opções de um pedido (as do SDK que os adapters usam): prazo de cada tentativa e novas tentativas. */
export interface AnthropicRequestOptions {
  timeout?: number;
  maxRetries?: number;
}

/** O que os adapters usam do SDK (os testes passam um cliente simulado, sem rede). */
export interface AnthropicMessagesClient {
  beta: {
    messages: {
      create(
        params: MessageCreateParamsNonStreaming,
        options?: AnthropicRequestOptions,
      ): Promise<BetaMessage>;
    };
  };
}

export interface AnthropicClientOptions {
  /** Cliente pronto (testes). Sem ele, o cliente é criado no primeiro uso com `apiKey`. */
  client?: AnthropicMessagesClient;
  apiKey?: string;
  model?: string;
}

/** Cliente da Claude API criado no primeiro uso: o worker sobe sem a chave e só a chamada falha. */
export class LazyAnthropicClient {
  private client: AnthropicMessagesClient | null;
  private readonly apiKey: string | undefined;
  readonly model: string;

  constructor(options: AnthropicClientOptions = {}) {
    this.client = options.client ?? null;
    this.apiKey = options.apiKey || undefined;
    this.model = options.model || DEFAULT_ANTHROPIC_MODEL;
  }

  get(): AnthropicMessagesClient {
    if (this.client) return this.client;
    if (!this.apiKey) {
      throw new AiOutputError(
        "not_configured",
        "Variável ANTHROPIC_API_KEY não definida (veja .env.example).",
      );
    }
    this.client = new Anthropic({ apiKey: this.apiKey });
    return this.client;
  }
}

const tokens = (u: {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}) => ({
  inputTokens:
    u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
  outputTokens: u.output_tokens,
});

/**
 * Consumo da resposta: uma linha por tentativa que gerou mensagem (o modelo pedido e, se ele recusou, o de
 * fallback). Sem `iterations`, a linha única do topo, com o modelo que respondeu.
 */
export function usagesOf(response: BetaMessage, requestedModel: string): AiUsage[] {
  const usage: BetaUsage = response.usage;
  const attempts = (usage.iterations ?? []).filter(
    (entry) => entry.type === "message" || entry.type === "fallback_message",
  );
  if (attempts.length === 0) {
    return [
      { provider: ANTHROPIC_PROVIDER, model: response.model || requestedModel, ...tokens(usage) },
    ];
  }
  return attempts.map((entry) => ({
    provider: ANTHROPIC_PROVIDER,
    model: ("model" in entry && entry.model) || requestedModel,
    ...tokens(entry),
  }));
}

/**
 * JSON da saída estruturada, lido só depois de conferir o `stop_reason`: recusa e corte nunca viram erro de
 * parse. As mensagens são fixas (vão para o log e para o `failedReason` do BullMQ): nunca a saída do modelo.
 * `what` completa a mensagem da recusa ("a checagem de consistência", "a sugestão de regras").
 */
export function readStructuredOutput(
  response: BetaMessage,
  usages: readonly AiUsage[],
  what: string,
): unknown {
  if (response.stop_reason === "refusal") {
    throw new AiOutputError("refusal", `O modelo recusou ${what}.`, usages);
  }
  if (
    response.stop_reason === "max_tokens" ||
    response.stop_reason === "model_context_window_exceeded"
  ) {
    throw new AiOutputError("truncated", "A resposta do modelo foi cortada por tamanho.", usages);
  }
  const output = response.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  try {
    return JSON.parse(output);
  } catch {
    throw new AiOutputError("invalid_output", "A resposta do modelo não é JSON.", usages);
  }
}
