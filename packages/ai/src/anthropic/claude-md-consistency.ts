// Adapter da Claude API para o juiz `CLAUDE.md` × regra (ADR-0007 e ADR-0011; feature 008). Mesmo desenho do
// juiz regra × regra: saída estruturada (`output_config.format`) lida aqui depois de conferir o `stop_reason`,
// e o consumo de toda resposta que chega, inclusive a descartada (`AiOutputError.usages`).
// Custo: o bloco do arquivo vem antes das regras e pode levar o marcador de cache de prompt
// (`cache_control`), para os lotes seguintes de regras lerem o arquivo do cache. O schema da saída é o mesmo
// em toda chamada (chaves `r1` a `r50`), para o começo do pedido não mudar entre os lotes.
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type {
  ClaudeMdRuleConflict,
  ClaudeMdRuleInput,
  ClaudeMdRuleJudge,
  ClaudeMdRuleVerdict,
} from "../claude-md-consistency/judge.js";
import {
  buildClaudeMdConsistencyMessage,
  CLAUDE_MD_CONSISTENCY_EXPLANATION_MAX,
  CLAUDE_MD_CONSISTENCY_RULE_KEYS,
  CLAUDE_MD_CONSISTENCY_SYSTEM_PROMPT,
} from "../claude-md-consistency/prompt.v1.js";
import { AiOutputError } from "../usage.js";
import {
  LazyAnthropicClient,
  readStructuredOutput,
  SERVER_SIDE_FALLBACK_BETA,
  usagesOf,
  type AnthropicClientOptions,
} from "./shared.js";

/**
 * Esforço da checagem, o mesmo do juiz regra × regra. Explícito para o custo não mudar com o padrão do
 * modelo; baixar exige medir a qualidade dos vereditos antes (é uma troca de custo por qualidade).
 */
export const CLAUDE_MD_CONSISTENCY_EFFORT = "high";

const verdictSchema = z.object({
  conflicts: z.array(
    z.object({ rule: z.enum(CLAUDE_MD_CONSISTENCY_RULE_KEYS), explanation: z.string() }),
  ),
});
// Só o JSON Schema do helper (já adaptado ao que a API aceita); a leitura é feita no `judge`.
const outputFormat = zodOutputFormat(verdictSchema);

export class AnthropicClaudeMdRuleJudge implements ClaudeMdRuleJudge {
  private readonly anthropic: LazyAnthropicClient;

  constructor(options: AnthropicClientOptions = {}) {
    this.anthropic = new LazyAnthropicClient(options);
  }

  async judge(input: ClaudeMdRuleInput): Promise<ClaudeMdRuleVerdict> {
    if (input.rules.length === 0) return { conflicts: [], usages: [] };

    const { claudeMdBlock, rulesBlock, ruleKeys } = buildClaudeMdConsistencyMessage(input);
    const response = await this.anthropic.get().beta.messages.create({
      model: this.anthropic.model,
      max_tokens: 16000,
      betas: [SERVER_SIDE_FALLBACK_BETA],
      fallbacks: "default",
      system: CLAUDE_MD_CONSISTENCY_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: claudeMdBlock,
              ...(input.cacheClaudeMd ? { cache_control: { type: "ephemeral" as const } } : {}),
            },
            { type: "text", text: rulesBlock },
          ],
        },
      ],
      output_config: {
        effort: CLAUDE_MD_CONSISTENCY_EFFORT,
        format: { type: outputFormat.type, schema: outputFormat.schema },
      },
    });
    const usages = usagesOf(response, this.anthropic.model);
    // Mensagens fixas: nunca a saída do modelo (vai para o log e para o `failedReason` do BullMQ).
    const fail = (message: string) => new AiOutputError("invalid_output", message, usages);
    const json = readStructuredOutput(response, usages, "a checagem do CLAUDE.md");
    const parsed = verdictSchema.safeParse(json);
    if (!parsed.success) throw fail("A resposta do modelo veio fora do formato esperado.");

    const seen = new Set<string>();
    const conflicts: ClaudeMdRuleConflict[] = [];
    for (const conflict of parsed.data.conflicts) {
      const ruleVersionId = ruleKeys.get(conflict.rule);
      const explanation = conflict.explanation.trim();
      // O schema aceita `r1` a `r50`; só valem as chaves das regras enviadas nesta chamada.
      if (!ruleVersionId || seen.has(conflict.rule) || explanation === "") {
        throw fail(
          "O modelo citou uma regra que não recebeu, repetiu uma regra ou devolveu um conflito sem explicação.",
        );
      }
      seen.add(conflict.rule);
      conflicts.push({
        ruleVersionId,
        explanation:
          explanation.length > CLAUDE_MD_CONSISTENCY_EXPLANATION_MAX
            ? `${explanation.slice(0, CLAUDE_MD_CONSISTENCY_EXPLANATION_MAX - 1)}…`
            : explanation,
      });
    }
    return { conflicts, usages };
  }
}
