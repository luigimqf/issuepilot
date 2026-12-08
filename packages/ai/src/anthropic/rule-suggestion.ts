// Adapter da Claude API para a sugestão de regras (ADR-0007; feature 006). Saída estruturada
// (`output_config.format`): o JSON é lido e validado aqui, depois de conferir o `stop_reason`. Toda resposta
// que chega leva o consumo junto, inclusive quando é descartada (`AiOutputError.usages`).
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import {
  buildRuleSuggestionMessage,
  RULE_SUGGESTION_SYSTEM_PROMPT,
} from "../suggestion/prompt.v1.js";
import {
  cleanSuggestions,
  RULE_SUGGESTION_CATEGORIES,
  RULE_SUGGESTION_SEVERITIES,
  type RuleSuggester,
  type RuleSuggestionInput,
  type RuleSuggestionResult,
} from "../suggestion/suggester.js";
import { AiOutputError } from "../usage.js";
import {
  LazyAnthropicClient,
  readStructuredOutput,
  SERVER_SIDE_FALLBACK_BETA,
  usagesOf,
  type AnthropicClientOptions,
} from "./shared.js";

/**
 * Esforço da sugestão. Explícito para o custo não mudar com o padrão do modelo; baixar exige medir a
 * qualidade das sugestões antes (é uma troca de custo por qualidade).
 */
export const RULE_SUGGESTION_EFFORT = "high";

const suggestionSchema = z.object({
  rules: z.array(
    z.object({
      title: z.string(),
      description: z.string(),
      category: z.enum(RULE_SUGGESTION_CATEGORIES),
      severity: z.enum(RULE_SUGGESTION_SEVERITIES),
    }),
  ),
});

export class AnthropicRuleSuggester implements RuleSuggester {
  private readonly anthropic: LazyAnthropicClient;

  constructor(options: AnthropicClientOptions = {}) {
    this.anthropic = new LazyAnthropicClient(options);
  }

  async suggest(input: RuleSuggestionInput): Promise<RuleSuggestionResult> {
    if (input.text.trim() === "") return { suggestions: [], usages: [] };

    const { text } = buildRuleSuggestionMessage(input);
    // Só o JSON Schema do helper (já adaptado ao que a API aceita); a leitura é feita aqui embaixo.
    const { type, schema: jsonSchema } = zodOutputFormat(suggestionSchema);
    const response = await this.anthropic.get().beta.messages.create({
      model: this.anthropic.model,
      max_tokens: 16000,
      betas: [SERVER_SIDE_FALLBACK_BETA],
      fallbacks: "default",
      system: RULE_SUGGESTION_SYSTEM_PROMPT,
      messages: [{ role: "user", content: text }],
      output_config: {
        effort: RULE_SUGGESTION_EFFORT,
        format: { type, schema: jsonSchema },
      },
    });
    const usages = usagesOf(response, this.anthropic.model);
    const json = readStructuredOutput(response, usages, "a sugestão de regras");
    const parsed = suggestionSchema.safeParse(json);
    if (!parsed.success) {
      throw new AiOutputError(
        "invalid_output",
        "A resposta do modelo veio fora do formato esperado.",
        usages,
      );
    }
    return { suggestions: cleanSuggestions(parsed.data.rules), usages };
  }
}
