// Adapter da Claude API para o juiz de consistência (ADR-0007). Único lugar do monorepo que importa o SDK
// da Anthropic. Saída estruturada (`output_config.format`): o JSON é lido e validado aqui, depois de conferir
// o `stop_reason`, para recusa e corte nunca virarem erro de parse do SDK (cuja mensagem cita a saída).
// Toda resposta que chega leva o consumo junto, inclusive quando é descartada (`AiOutputError.usages`).
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type {
  BetaMessage,
  BetaUsage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import type {
  RuleConsistencyConflict,
  RuleConsistencyInput,
  RuleConsistencyJudge,
  RuleConsistencyVerdict,
} from "../consistency/judge.js";
import {
  buildRuleConsistencyMessage,
  RULE_CONSISTENCY_EXPLANATION_MAX,
  RULE_CONSISTENCY_SYSTEM_PROMPT,
} from "../consistency/prompt.v2.js";
import { AiOutputError, type AiUsage } from "../usage.js";

export const ANTHROPIC_PROVIDER = "anthropic";
/** Usado quando `ANTHROPIC_MODEL` não está definido; o mesmo do .env.example. */
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";
/**
 * Esforço da checagem. Explícito para o custo não mudar com o padrão do modelo; baixar exige medir a
 * qualidade dos vereditos antes (é uma troca de custo por qualidade).
 */
export const RULE_CONSISTENCY_EFFORT = "high";
/**
 * Fallback no servidor quando o modelo pedido recusa por política: o próprio pedido roda no modelo de
 * fallback padrão, na mesma chamada. Cada modelo que respondeu vira uma linha de consumo.
 */
export const SERVER_SIDE_FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** O que o adapter usa do SDK (os testes passam um cliente simulado, sem rede). */
export interface AnthropicMessagesClient {
  beta: { messages: { create(params: MessageCreateParamsNonStreaming): Promise<BetaMessage> } };
}

export interface AnthropicRuleConsistencyOptions {
  /** Cliente pronto (testes). Sem ele, o cliente é criado no primeiro uso com `apiKey`. */
  client?: AnthropicMessagesClient;
  apiKey?: string;
  model?: string;
}

/** Schema da saída: a chave da candidata só pode ser uma das enviadas (`c1`, `c2`…). */
function verdictSchema(keys: readonly [string, ...string[]]) {
  return z.object({
    conflicts: z.array(z.object({ candidate: z.enum(keys), explanation: z.string() })),
  });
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

export class AnthropicRuleConsistencyJudge implements RuleConsistencyJudge {
  private client: AnthropicMessagesClient | null;
  private readonly apiKey: string | undefined;
  private readonly model: string;

  constructor(options: AnthropicRuleConsistencyOptions = {}) {
    this.client = options.client ?? null;
    this.apiKey = options.apiKey || undefined;
    this.model = options.model || DEFAULT_ANTHROPIC_MODEL;
  }

  /** A chave só é exigida no primeiro uso: o worker sobe sem ela e só a checagem falha. */
  private getClient(): AnthropicMessagesClient {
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

  /**
   * Consumo da resposta: uma linha por tentativa que gerou mensagem (o modelo pedido e, se ele recusou, o de
   * fallback). Sem `iterations`, a linha única do topo, com o modelo que respondeu.
   */
  private usagesOf(response: BetaMessage): AiUsage[] {
    const usage: BetaUsage = response.usage;
    const attempts = (usage.iterations ?? []).filter(
      (entry) => entry.type === "message" || entry.type === "fallback_message",
    );
    if (attempts.length === 0) {
      return [
        { provider: ANTHROPIC_PROVIDER, model: response.model || this.model, ...tokens(usage) },
      ];
    }
    return attempts.map((entry) => ({
      provider: ANTHROPIC_PROVIDER,
      model: ("model" in entry && entry.model) || this.model,
      ...tokens(entry),
    }));
  }

  async judge(input: RuleConsistencyInput): Promise<RuleConsistencyVerdict> {
    if (input.candidates.length === 0) return { conflicts: [], usages: [] };

    const { text, candidateKeys } = buildRuleConsistencyMessage(input);
    const keys = [...candidateKeys.keys()] as [string, ...string[]];
    const schema = verdictSchema(keys);
    // Só o JSON Schema do helper (já adaptado ao que a API aceita); a leitura é feita aqui embaixo.
    const { type, schema: jsonSchema } = zodOutputFormat(schema);
    const response = await this.getClient().beta.messages.create({
      model: this.model,
      max_tokens: 16000,
      betas: [SERVER_SIDE_FALLBACK_BETA],
      fallbacks: "default",
      system: RULE_CONSISTENCY_SYSTEM_PROMPT,
      messages: [{ role: "user", content: text }],
      output_config: {
        effort: RULE_CONSISTENCY_EFFORT,
        format: { type, schema: jsonSchema },
      },
    });
    const usages = this.usagesOf(response);
    // Mensagens fixas: nunca a saída do modelo (vai para o log e para o `failedReason` do BullMQ).
    const fail = (reason: "refusal" | "truncated" | "invalid_output", message: string) =>
      new AiOutputError(reason, message, usages);

    if (response.stop_reason === "refusal") {
      throw fail("refusal", "O modelo recusou a checagem de consistência.");
    }
    if (
      response.stop_reason === "max_tokens" ||
      response.stop_reason === "model_context_window_exceeded"
    ) {
      throw fail("truncated", "A resposta do modelo foi cortada por tamanho.");
    }
    const output = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("");
    let json: unknown;
    try {
      json = JSON.parse(output);
    } catch {
      throw fail("invalid_output", "A resposta do modelo não é JSON.");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw fail("invalid_output", "A resposta do modelo veio fora do formato esperado.");
    }

    const seen = new Set<string>();
    const conflicts: RuleConsistencyConflict[] = [];
    for (const conflict of parsed.data.conflicts) {
      const explanation = conflict.explanation.trim();
      if (seen.has(conflict.candidate) || explanation === "") {
        throw fail(
          "invalid_output",
          "O modelo repetiu uma candidata ou devolveu um conflito sem explicação.",
        );
      }
      seen.add(conflict.candidate);
      conflicts.push({
        ruleVersionId: candidateKeys.get(conflict.candidate)!,
        explanation:
          explanation.length > RULE_CONSISTENCY_EXPLANATION_MAX
            ? `${explanation.slice(0, RULE_CONSISTENCY_EXPLANATION_MAX - 1)}…`
            : explanation,
      });
    }
    return { conflicts, usages };
  }
}
