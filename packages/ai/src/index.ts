// Clientes da Claude API e da Voyage atrás de interfaces; prompts versionados; registro de consumo
// (ADR-0007). O pacote não conhece o banco: devolve o consumo e quem chama grava `ai_usage_records`.
export {
  ANTHROPIC_PROVIDER,
  AnthropicRuleConsistencyJudge,
  DEFAULT_ANTHROPIC_MODEL,
  RULE_CONSISTENCY_EFFORT,
  SERVER_SIDE_FALLBACK_BETA,
  type AnthropicMessagesClient,
  type AnthropicRuleConsistencyOptions,
} from "./anthropic/rule-consistency.js";
export type {
  RuleConsistencyConflict,
  RuleConsistencyInput,
  RuleConsistencyJudge,
  RuleConsistencyVerdict,
  RuleForJudgment,
} from "./consistency/judge.js";
export {
  buildRuleConsistencyMessage,
  candidateKey,
  RULE_CONSISTENCY_EXPLANATION_MAX,
  RULE_CONSISTENCY_PROMPT_VERSION,
  RULE_CONSISTENCY_SYSTEM_PROMPT,
} from "./consistency/prompt.v2.js";
export { createAiClients, type AiClients, type AiEnv } from "./factory.js";
export {
  FAKE_AI_CONFLICTS,
  FAKE_AI_PROVIDER,
  FAKE_RULE_CONSISTENCY_MODEL,
  FakeRuleConsistencyJudge,
  fakeUsage,
} from "./fake/judge.js";
export { redactSecrets, SECRET_PLACEHOLDER, type RedactionResult } from "./secrets.js";
export { AiOutputError, type AiOutputErrorReason, type AiUsage } from "./usage.js";
