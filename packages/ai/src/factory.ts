// Clientes de IA do servidor a partir do ambiente (.env.example). O fake só existe em teste, como o de
// integrações: `AI_PROVIDER=fake` fora de `NODE_ENV=test` impede a subida.
import { AnthropicRuleConsistencyJudge } from "./anthropic/rule-consistency.js";
import type { RuleConsistencyJudge } from "./consistency/judge.js";
import { FakeRuleConsistencyJudge } from "./fake/judge.js";

export type AiEnv = Partial<
  Record<"AI_PROVIDER" | "NODE_ENV" | "ANTHROPIC_API_KEY" | "ANTHROPIC_MODEL", string>
>;

export interface AiClients {
  ruleConsistency: RuleConsistencyJudge;
  /** Presente só com `AI_PROVIDER=fake`, para os testes conferirem chamadas e programarem falhas. */
  fake?: FakeRuleConsistencyJudge;
}

export function createAiClients(env: AiEnv): AiClients {
  const provider = env.AI_PROVIDER || "anthropic";
  if (provider === "fake") {
    if (env.NODE_ENV !== "test") {
      throw new Error("AI_PROVIDER=fake só é aceito com NODE_ENV=test.");
    }
    const fake = new FakeRuleConsistencyJudge();
    return { ruleConsistency: fake, fake };
  }
  if (provider !== "anthropic") {
    throw new Error(`AI_PROVIDER desconhecido: "${provider}" (use "anthropic" ou "fake").`);
  }
  return {
    ruleConsistency: new AnthropicRuleConsistencyJudge({
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.ANTHROPIC_MODEL,
    }),
  };
}
