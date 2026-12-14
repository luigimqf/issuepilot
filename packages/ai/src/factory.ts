// Clientes de IA do servidor a partir do ambiente (.env.example). O fake só existe em teste, como o de
// integrações: `AI_PROVIDER=fake` fora de `NODE_ENV=test` impede a subida.
import { AnthropicClaudeMdRuleJudge } from "./anthropic/claude-md-consistency.js";
import { AnthropicRuleConsistencyJudge } from "./anthropic/rule-consistency.js";
import { AnthropicRuleSuggester } from "./anthropic/rule-suggestion.js";
import { AnthropicFeedbackConflictJudge } from "./anthropic/feedback-conflict.js";
import { AnthropicSpecConflictJudge } from "./anthropic/spec-conflict.js";
import type { ClaudeMdRuleJudge } from "./claude-md-consistency/judge.js";
import type { RuleConsistencyJudge } from "./consistency/judge.js";
import { FakeClaudeMdRuleJudge } from "./fake/claude-md-judge.js";
import { FakeRuleConsistencyJudge } from "./fake/judge.js";
import { FakeFeedbackConflictJudge } from "./fake/feedback-judge.js";
import { FakeSpecConflictJudge } from "./fake/spec-judge.js";
import { FakeRuleSuggester } from "./fake/suggester.js";
import type { FeedbackConflictJudge } from "./feedback-conflict/judge.js";
import type { SpecConflictJudge } from "./spec-conflict/judge.js";
import type { RuleSuggester } from "./suggestion/suggester.js";

export type AiEnv = Partial<
  Record<"AI_PROVIDER" | "NODE_ENV" | "ANTHROPIC_API_KEY" | "ANTHROPIC_MODEL", string>
>;

export interface AiClients {
  ruleConsistency: RuleConsistencyJudge;
  /** Sugestão de regras a partir de documento indexado (feature 006). */
  ruleSuggester: RuleSuggester;
  /** Checagem `CLAUDE.md` × regra (feature 008). */
  claudeMdConsistency: ClaudeMdRuleJudge;
  /** Validação de conflito da spec e do feedback com as regras (feature 011). */
  specConflict: SpecConflictJudge;
  /** Presente só com `AI_PROVIDER=fake`: o juiz fake de conflito da spec, para os testes. */
  fakeSpecConflict?: FakeSpecConflictJudge;
  /** Validação do feedback com regras, trechos da base e critérios de aceite (feature 012). */
  feedbackConflict: FeedbackConflictJudge;
  /** Presente só com `AI_PROVIDER=fake`: o juiz fake do feedback, para os testes. */
  fakeFeedbackConflict?: FakeFeedbackConflictJudge;
  /** Presente só com `AI_PROVIDER=fake`, para os testes conferirem chamadas e programarem falhas. */
  fake?: FakeRuleConsistencyJudge;
  /** Presente só com `AI_PROVIDER=fake`: o juiz fake de `CLAUDE.md` × regra, para os testes. */
  fakeClaudeMd?: FakeClaudeMdRuleJudge;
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
    const fakeClaudeMd = new FakeClaudeMdRuleJudge();
    const fakeSpecConflict = new FakeSpecConflictJudge();
    const fakeFeedbackConflict = new FakeFeedbackConflictJudge();
    return {
      feedbackConflict: fakeFeedbackConflict,
      fakeFeedbackConflict,
      specConflict: fakeSpecConflict,
      fakeSpecConflict,
      ruleConsistency: fake,
      fake,
      ruleSuggester: fakeSuggester,
      fakeSuggester,
      claudeMdConsistency: fakeClaudeMd,
      fakeClaudeMd,
    };
  }
  if (provider !== "anthropic") {
    throw new Error(`AI_PROVIDER desconhecido: "${provider}" (use "anthropic" ou "fake").`);
  }
  const options = { apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL };
  return {
    ruleConsistency: new AnthropicRuleConsistencyJudge(options),
    ruleSuggester: new AnthropicRuleSuggester(options),
    claudeMdConsistency: new AnthropicClaudeMdRuleJudge(options),
    specConflict: new AnthropicSpecConflictJudge(options),
    feedbackConflict: new AnthropicFeedbackConflictJudge(options),
  };
}
