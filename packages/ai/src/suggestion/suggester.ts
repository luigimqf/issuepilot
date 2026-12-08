// Sugestão de regras a partir de um documento indexado (ADR-0007; feature 006). Interface sem fornecedor: o
// adapter da Claude API e o fake a implementam. O pacote não grava nada: devolve o consumo para quem chama
// gravar `ai_usage_records` (também quando a resposta é descartada: ver `AiOutputError.usages`).
import type { AiUsage } from "../usage.js";

/** Categorias e severidades de regra que o modelo pode devolver (as do catálogo de regras da 005). */
export const RULE_SUGGESTION_CATEGORIES = [
  "compliance",
  "security",
  "architecture",
  "code",
  "business",
] as const;
export const RULE_SUGGESTION_SEVERITIES = ["blocker", "warning", "info"] as const;

/** Teto de regras sugeridas por documento (spec 006, Q6). */
export const RULE_SUGGESTION_MAX_RULES = 10;

/** Limites do título e da descrição de uma regra (os de `RuleInput` no contrato). */
export const RULE_SUGGESTION_LIMITS = { titleMin: 3, title: 200, description: 10000 } as const;

export interface RuleSuggestionInput {
  /** Tipo do documento (`compliance`, `architecture`…), só para orientar o modelo. */
  docType: string;
  /** Texto do documento. É dado do tenant: vai delimitado, depois da varredura de segredos. */
  text: string;
}

export interface SuggestedRule {
  title: string;
  description: string;
  category: (typeof RULE_SUGGESTION_CATEGORIES)[number];
  severity: (typeof RULE_SUGGESTION_SEVERITIES)[number];
}

export interface RuleSuggestionResult {
  /** No máximo `RULE_SUGGESTION_MAX_RULES`, sem títulos repetidos. */
  suggestions: SuggestedRule[];
  /** Consumo da chamada: uma entrada por modelo que respondeu. Vazio quando não houve chamada. */
  usages: AiUsage[];
}

export interface RuleSuggester {
  suggest(input: RuleSuggestionInput): Promise<RuleSuggestionResult>;
}

/** Título comparável: sem maiúsculas, acentos nem espaços repetidos. */
export function normalizeRuleTitle(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Limpa as candidatas do modelo: apara, corta o título e a descrição nos limites, tira as sem descrição, as
 * de título curto demais e as de título repetido, e fica com as primeiras `RULE_SUGGESTION_MAX_RULES`.
 */
export function cleanSuggestions(candidates: readonly SuggestedRule[]): SuggestedRule[] {
  const seen = new Set<string>();
  const result: SuggestedRule[] = [];
  for (const candidate of candidates) {
    const title = candidate.title.trim().slice(0, RULE_SUGGESTION_LIMITS.title);
    const description = candidate.description.trim().slice(0, RULE_SUGGESTION_LIMITS.description);
    const key = normalizeRuleTitle(title);
    if (title.length < RULE_SUGGESTION_LIMITS.titleMin || description === "" || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push({ ...candidate, title, description });
    if (result.length === RULE_SUGGESTION_MAX_RULES) break;
  }
  return result;
}
