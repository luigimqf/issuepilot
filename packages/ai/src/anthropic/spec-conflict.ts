// Adapter da Claude API para o juiz de conflito texto × regras (ADR-0007 e ADR-0014; feature 011). Mesmo
// desenho do juiz `CLAUDE.md` × regra: saída estruturada (`output_config.format`) lida aqui depois de conferir
// o `stop_reason`, e o consumo de toda resposta que chega, inclusive a descartada (`AiOutputError.usages`).
// O bloco do texto vem antes das regras e pode levar o marcador de cache de prompt, para os lotes seguintes
// de regras lerem o texto do cache.
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type {
  SpecConflict,
  SpecConflictInput,
  SpecConflictJudge,
  SpecConflictVerdict,
} from "../spec-conflict/judge.js";
import {
  buildSpecConflictMessage,
  SPEC_CONFLICT_EXPLANATION_MAX,
  SPEC_CONFLICT_RULE_KEYS,
  SPEC_CONFLICT_SYSTEM_PROMPT,
} from "../spec-conflict/prompt.v1.js";
import { AiOutputError } from "../usage.js";
import {
  LazyAnthropicClient,
  readStructuredOutput,
  SERVER_SIDE_FALLBACK_BETA,
  usagesOf,
  type AnthropicClientOptions,
} from "./shared.js";

/**
 * Esforço da validação. Menor que o das checagens de consistência (que rodam em segundo plano): aqui o dev
 * espera a resposta, e a API desiste em `RULE_CONFLICT_WAIT_MS` (ADR-0014). Explícito para o custo e o tempo
 * não mudarem com o padrão do modelo; mexer nele exige medir a qualidade dos vereditos e o tempo de resposta.
 */
export const SPEC_CONFLICT_EFFORT = "medium";

/**
 * Prazo de cada pedido do juiz e sem novas tentativas do SDK (o padrão é 10 minutos e duas novas tentativas).
 * A fila `conflicts` roda 4 julgamentos por vez: com o padrão, um pico de lentidão ou de sobrecarga da Claude
 * API prenderia as 4 vagas por minutos, e todo pedido de todo dev venceria o prazo na fila (503). Com 60 s,
 * o julgamento que passa da espera da API (no máximo 29 s) ainda termina e guarda o veredito para a
 * repetição (ADR-0014); quem falha volta como erro do job, e o dev repete.
 */
export const SPEC_CONFLICT_REQUEST_OPTIONS = { timeout: 60_000, maxRetries: 0 } as const;

const verdictSchema = z.object({
  conflicts: z.array(z.object({ rule: z.enum(SPEC_CONFLICT_RULE_KEYS), explanation: z.string() })),
});
// Só o JSON Schema do helper (já adaptado ao que a API aceita); a leitura é feita no `judge`.
const outputFormat = zodOutputFormat(verdictSchema);

export class AnthropicSpecConflictJudge implements SpecConflictJudge {
  private readonly anthropic: LazyAnthropicClient;

  constructor(options: AnthropicClientOptions = {}) {
    this.anthropic = new LazyAnthropicClient(options);
  }

  async judge(input: SpecConflictInput): Promise<SpecConflictVerdict> {
    if (input.rules.length === 0) return { conflicts: [], usages: [] };

    const { textBlock, rulesBlock, ruleKeys } = buildSpecConflictMessage(input);
    const response = await this.anthropic.get().beta.messages.create(
      {
        model: this.anthropic.model,
        max_tokens: 8000,
        betas: [SERVER_SIDE_FALLBACK_BETA],
        fallbacks: "default",
        system: SPEC_CONFLICT_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: textBlock,
                ...(input.cacheText ? { cache_control: { type: "ephemeral" as const } } : {}),
              },
              { type: "text", text: rulesBlock },
            ],
          },
        ],
        output_config: {
          effort: SPEC_CONFLICT_EFFORT,
          format: { type: outputFormat.type, schema: outputFormat.schema },
        },
      },
      SPEC_CONFLICT_REQUEST_OPTIONS,
    );
    const usages = usagesOf(response, this.anthropic.model);
    // Mensagens fixas: nunca a saída do modelo (vai para o log e para o `failedReason` do BullMQ).
    const fail = (message: string) => new AiOutputError("invalid_output", message, usages);
    const json = readStructuredOutput(response, usages, "a validação de conflito");
    const parsed = verdictSchema.safeParse(json);
    if (!parsed.success) throw fail("A resposta do modelo veio fora do formato esperado.");

    const seen = new Set<string>();
    const conflicts: SpecConflict[] = [];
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
          explanation.length > SPEC_CONFLICT_EXPLANATION_MAX
            ? `${explanation.slice(0, SPEC_CONFLICT_EXPLANATION_MAX - 1)}…`
            : explanation,
      });
    }
    return { conflicts, usages };
  }
}
