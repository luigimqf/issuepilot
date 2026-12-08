// Adapter da Claude API para o juiz de consistência (ADR-0007). Único lugar do monorepo que importa o SDK
// da Anthropic. Saída estruturada (`output_config.format`): o JSON é lido e validado aqui, depois de conferir
// o `stop_reason`, para recusa e corte nunca virarem erro de parse do SDK (cuja mensagem cita a saída).
// Toda resposta que chega leva o consumo junto, inclusive quando é descartada (`AiOutputError.usages`).
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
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
import { AiOutputError } from "../usage.js";
import {
  LazyAnthropicClient,
  readStructuredOutput,
  SERVER_SIDE_FALLBACK_BETA,
  usagesOf,
  type AnthropicClientOptions,
} from "./shared.js";

export {
  ANTHROPIC_PROVIDER,
  DEFAULT_ANTHROPIC_MODEL,
  SERVER_SIDE_FALLBACK_BETA,
  type AnthropicMessagesClient,
} from "./shared.js";

/**
 * Esforço da checagem. Explícito para o custo não mudar com o padrão do modelo; baixar exige medir a
 * qualidade dos vereditos antes (é uma troca de custo por qualidade).
 */
export const RULE_CONSISTENCY_EFFORT = "high";

export type AnthropicRuleConsistencyOptions = AnthropicClientOptions;

/** Schema da saída: a chave da candidata só pode ser uma das enviadas (`c1`, `c2`…). */
function verdictSchema(keys: readonly [string, ...string[]]) {
  return z.object({
    conflicts: z.array(z.object({ candidate: z.enum(keys), explanation: z.string() })),
  });
}

export class AnthropicRuleConsistencyJudge implements RuleConsistencyJudge {
  private readonly anthropic: LazyAnthropicClient;

  constructor(options: AnthropicRuleConsistencyOptions = {}) {
    this.anthropic = new LazyAnthropicClient(options);
  }

  async judge(input: RuleConsistencyInput): Promise<RuleConsistencyVerdict> {
    if (input.candidates.length === 0) return { conflicts: [], usages: [] };

    const { text, candidateKeys } = buildRuleConsistencyMessage(input);
    const keys = [...candidateKeys.keys()] as [string, ...string[]];
    const schema = verdictSchema(keys);
    // Só o JSON Schema do helper (já adaptado ao que a API aceita); a leitura é feita aqui embaixo.
    const { type, schema: jsonSchema } = zodOutputFormat(schema);
    const response = await this.anthropic.get().beta.messages.create({
      model: this.anthropic.model,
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
    const usages = usagesOf(response, this.anthropic.model);
    // Mensagens fixas: nunca a saída do modelo (vai para o log e para o `failedReason` do BullMQ).
    const fail = (reason: "refusal" | "truncated" | "invalid_output", message: string) =>
      new AiOutputError(reason, message, usages);
    const json = readStructuredOutput(response, usages, "a checagem de consistência");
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
