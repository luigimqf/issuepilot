// Clientes de IA do servidor a partir do ambiente (.env.example). O fake só existe em teste, como o de
// integrações: `AI_PROVIDER=fake` fora de `NODE_ENV=test` impede a subida.
import { AnthropicRuleConsistencyJudge } from "./anthropic/rule-consistency.js";
import { AnthropicRuleSuggester } from "./anthropic/rule-suggestion.js";
import type { RuleConsistencyJudge } from "./consistency/judge.js";
import { FakeRuleConsistencyJudge } from "./fake/judge.js";
import { FakeRuleSuggester } from "./fake/suggester.js";
import type { RuleSuggester } from "./suggestion/suggester.js";

export type AiEnv = Partial<
  Record<"AI_PROVIDER" | "NODE_ENV" | "ANTHROPIC_API_KEY" | "ANTHROPIC_MODEL", string>
>;

export interface AiClients {
  ruleConsistency: RuleConsistencyJudge;
  /** Sugestão de regras a partir de documento indexado (feature 006). */
  ruleSuggester: RuleSuggester;
  /** Presente só com `AI_PROVIDER=fake`, para os testes conferirem chamadas e programarem falhas. */
  fake?: FakeRuleConsistencyJudge;
  /** Presente só com `AI_PROVIDER=fake`: o sugeridor fake, para os testes. */
  fakeSuggester?: FakeRuleSuggester;
}

export function createAiClients(env: AiEnv): AiClients {
  const provider = env.AI_PROVIDER || "anthropic";
  if (provider === "fake") {
    if (env.NODE_ENV !== "test") {
      throw new Error("AI_PROVIDER=fake só é aceito com NODE_ENV=test.");
    }
    const fake = new FakeRuleConsistencyJudge();
    const fakeSuggester = new FakeRuleSuggester();
    return { ruleConsistency: fake, fake, ruleSuggester: fakeSuggester, fakeSuggester };
  }
  if (provider !== "anthropic") {
    throw new Error(`AI_PROVIDER desconhecido: "${provider}" (use "anthropic" ou "fake").`);
  }
  const options = { apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL };
  return {
    ruleConsistency: new AnthropicRuleConsistencyJudge(options),
    ruleSuggester: new AnthropicRuleSuggester(options),
  };
}
