// Adapter da Claude API para o juiz do feedback (ADR-0007 e ADR-0014; feature 012). Mesmo desenho do juiz
// texto × regras da spec: saída estruturada (`output_config.format`) lida aqui depois de conferir o
// `stop_reason`, o consumo de toda resposta que chega, inclusive a descartada (`AiOutputError.usages`), e o
// mesmo esforço e prazo (o dev espera a resposta, e a API desiste em `RULE_CONFLICT_WAIT_MS`).
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import {
  hasNothingToJudge,
  NO_SCOPE_CHANGE,
  type DocumentConflict,
  type FeedbackConflictInput,
  type FeedbackConflictJudge,
  type FeedbackConflictVerdict,
} from "../feedback-conflict/judge.js";
import {
  buildFeedbackConflictMessage,
  FEEDBACK_CONFLICT_CHUNK_KEYS,
  FEEDBACK_CONFLICT_SYSTEM_PROMPT,
} from "../feedback-conflict/prompt.v1.js";
import type { SpecConflict } from "../spec-conflict/judge.js";
import {
  SPEC_CONFLICT_EXPLANATION_MAX,
  SPEC_CONFLICT_RULE_KEYS,
} from "../spec-conflict/prompt.v1.js";
import { AiOutputError } from "../usage.js";
import {
  LazyAnthropicClient,
  readStructuredOutput,
  SERVER_SIDE_FALLBACK_BETA,
  usagesOf,
  type AnthropicClientOptions,
} from "./shared.js";
import { SPEC_CONFLICT_EFFORT, SPEC_CONFLICT_REQUEST_OPTIONS } from "./spec-conflict.js";

const verdictSchema = z.object({
  ruleConflicts: z.array(
    z.object({ rule: z.enum(SPEC_CONFLICT_RULE_KEYS), explanation: z.string() }),
  ),
  documentConflicts: z.array(
    z.object({ document: z.enum(FEEDBACK_CONFLICT_CHUNK_KEYS), explanation: z.string() }),
  ),
  scopeChange: z.object({
    detected: z.boolean(),
    criteria: z.array(z.string()),
    explanation: z.string(),
  }),
});
// Só o JSON Schema do helper (já adaptado ao que a API aceita); a leitura é feita no `judge`.
const outputFormat = zodOutputFormat(verdictSchema);

const clip = (explanation: string) =>
  explanation.length > SPEC_CONFLICT_EXPLANATION_MAX
    ? `${explanation.slice(0, SPEC_CONFLICT_EXPLANATION_MAX - 1)}…`
    : explanation;

export class AnthropicFeedbackConflictJudge implements FeedbackConflictJudge {
  private readonly anthropic: LazyAnthropicClient;

  constructor(options: AnthropicClientOptions = {}) {
    this.anthropic = new LazyAnthropicClient(options);
  }

  async judge(input: FeedbackConflictInput): Promise<FeedbackConflictVerdict> {
    if (hasNothingToJudge(input)) {
      return { conflicts: [], documentConflicts: [], scopeChange: NO_SCOPE_CHANGE, usages: [] };
    }

    const { textBlock, contextBlock, ruleKeys, chunkKeys, criterionCodes } =
      buildFeedbackConflictMessage(input);
    const response = await this.anthropic.get().beta.messages.create(
      {
        model: this.anthropic.model,
        max_tokens: 8000,
        betas: [SERVER_SIDE_FALLBACK_BETA],
        fallbacks: "default",
        system: FEEDBACK_CONFLICT_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: textBlock,
                ...(input.cacheText ? { cache_control: { type: "ephemeral" as const } } : {}),
              },
              { type: "text", text: contextBlock },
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
    const json = readStructuredOutput(response, usages, "a validação do feedback");
    const parsed = verdictSchema.safeParse(json);
    if (!parsed.success) throw fail("A resposta do modelo veio fora do formato esperado.");

    // Os schemas aceitam todas as chaves (`r1`–`r50`, `d1`–`d8`); só valem as enviadas nesta chamada.
    const collect = <T>(
      items: ReadonlyArray<{ key: string; explanation: string }>,
      keys: Map<string, string>,
      build: (id: string, explanation: string) => T,
    ): T[] => {
      const seen = new Set<string>();
      return items.map((item) => {
        const id = keys.get(item.key);
        const explanation = item.explanation.trim();
        if (!id || seen.has(item.key) || explanation === "") {
          throw fail(
            "O modelo citou uma regra ou um trecho que não recebeu, repetiu uma chave ou devolveu um conflito sem explicação.",
          );
        }
        seen.add(item.key);
        return build(id, clip(explanation));
      });
    };
    const conflicts = collect<SpecConflict>(
      parsed.data.ruleConflicts.map((c) => ({ key: c.rule, explanation: c.explanation })),
      ruleKeys,
      (ruleVersionId, explanation) => ({ ruleVersionId, explanation }),
    );
    const documentConflicts = collect<DocumentConflict>(
      parsed.data.documentConflicts.map((c) => ({ key: c.document, explanation: c.explanation })),
      chunkKeys,
      (documentVersionId, explanation) => ({ documentVersionId, explanation }),
    );

    const scope = parsed.data.scopeChange;
    if (!scope.detected) {
      return { conflicts, documentConflicts, scopeChange: NO_SCOPE_CHANGE, usages };
    }
    const criteria = [...new Set(scope.criteria.map((code) => code.trim()))];
    const explanation = scope.explanation.trim();
    if (
      criteria.length === 0 ||
      explanation === "" ||
      criteria.some((code) => !criterionCodes.includes(code))
    ) {
      throw fail(
        "O modelo apontou mudança de escopo sem critério, sem explicação ou com um critério que não recebeu.",
      );
    }
    return {
      conflicts,
      documentConflicts,
      scopeChange: {
        detected: true,
        affectedAcceptanceCriteria: criteria,
        explanation: clip(explanation),
      },
      usages,
    };
  }
}
