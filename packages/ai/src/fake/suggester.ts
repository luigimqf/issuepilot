// Sugeridor fake de regras (AI_PROVIDER=fake, só com NODE_ENV=test): determinístico, sem rede. Sugere as
// regras fixas cujo assunto aparece no texto; os testes conferem as chamadas e programam falhas.
import { buildRuleSuggestionMessage } from "../suggestion/prompt.v1.js";
import {
  cleanSuggestions,
  normalizeRuleTitle,
  type RuleSuggester,
  type RuleSuggestionInput,
  type RuleSuggestionResult,
  type SuggestedRule,
} from "../suggestion/suggester.js";
import type { AiUsage } from "../usage.js";
import { FAKE_AI_PROVIDER } from "./judge.js";

export const FAKE_RULE_SUGGESTION_MODEL = "fake-rule-suggestion";

/** Regras que o fake sugere quando o texto (sem maiúsculas nem acentos) contém o assunto. */
export const FAKE_AI_SUGGESTIONS: ReadonlyArray<{ subject: string; rule: SuggestedRule }> = [
  {
    // Cenário "Regras sugeridas a partir do documento" da spec 006.
    subject: "dados pessoais",
    rule: {
      title: "Nunca registrar dados pessoais em logs",
      description:
        "Logs de aplicação não podem conter dados pessoais, como CPF, e-mail ou telefone.",
      category: "compliance",
      severity: "blocker",
    },
  },
  {
    subject: "migracoes",
    rule: {
      title: "Migrações precisam ser reversíveis",
      description: "Toda migração de banco tem o caminho de volta escrito e testado.",
      category: "architecture",
      severity: "warning",
    },
  },
];

/** Consumo estável, proporcional ao tamanho da mensagem (para os testes de `ai_usage_records`). */
export function fakeSuggestionUsage(input: RuleSuggestionInput, outputTokens = 0): AiUsage {
  const { text } = buildRuleSuggestionMessage(input);
  return {
    provider: FAKE_AI_PROVIDER,
    model: FAKE_RULE_SUGGESTION_MODEL,
    inputTokens: Math.ceil(text.length / 4),
    outputTokens,
  };
}

export class FakeRuleSuggester implements RuleSuggester {
  /** Entradas recebidas, na ordem das chamadas. */
  readonly calls: RuleSuggestionInput[] = [];
  private nextFailure: Error | ((input: RuleSuggestionInput) => Error) | null = null;
  private nextSuggestions: SuggestedRule[] | null = null;

  /**
   * A próxima sugestão falha com este erro (uma vez). Com uma função, o erro é montado com a entrada
   * recebida (para levar o consumo em `AiOutputError.usages`, como o adapter real).
   */
  failNext(error: Error | ((input: RuleSuggestionInput) => Error)): void {
    this.nextFailure = error;
  }

  /** A próxima sugestão devolve estas candidatas (uma vez), em vez das fixas. */
  suggestNext(suggestions: SuggestedRule[]): void {
    this.nextSuggestions = suggestions;
  }

  async suggest(input: RuleSuggestionInput): Promise<RuleSuggestionResult> {
    this.calls.push(input);
    if (this.nextFailure) {
      const error = this.nextFailure;
      this.nextFailure = null;
      throw typeof error === "function" ? error(input) : error;
    }
    if (input.text.trim() === "") return { suggestions: [], usages: [] };
    let candidates: SuggestedRule[];
    if (this.nextSuggestions) {
      candidates = this.nextSuggestions;
      this.nextSuggestions = null;
    } else {
      const text = normalizeRuleTitle(input.text);
      candidates = FAKE_AI_SUGGESTIONS.filter((entry) => text.includes(entry.subject)).map(
        (entry) => entry.rule,
      );
    }
    const suggestions = cleanSuggestions(candidates);
    return { suggestions, usages: [fakeSuggestionUsage(input, suggestions.length * 60)] };
  }
}
