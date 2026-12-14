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
export { AnthropicRuleSuggester, RULE_SUGGESTION_EFFORT } from "./anthropic/rule-suggestion.js";
export type { AnthropicClientOptions } from "./anthropic/shared.js";
export { createAiClients, type AiClients, type AiEnv } from "./factory.js";
export {
  FAKE_AI_SUGGESTIONS,
  FAKE_RULE_SUGGESTION_MODEL,
  FakeRuleSuggester,
  fakeSuggestionUsage,
} from "./fake/suggester.js";
export {
  buildRuleSuggestionMessage,
  RULE_SUGGESTION_MAX_CHARS,
  RULE_SUGGESTION_PROMPT_VERSION,
  RULE_SUGGESTION_SYSTEM_PROMPT,
} from "./suggestion/prompt.v1.js";
export {
  cleanSuggestions,
  normalizeRuleTitle,
  RULE_SUGGESTION_CATEGORIES,
  RULE_SUGGESTION_LIMITS,
  RULE_SUGGESTION_MAX_RULES,
  RULE_SUGGESTION_SEVERITIES,
  type RuleSuggester,
  type RuleSuggestionInput,
  type RuleSuggestionResult,
  type SuggestedRule,
} from "./suggestion/suggester.js";
export {
  FAKE_AI_CONFLICTS,
  FAKE_AI_PROVIDER,
  FAKE_RULE_CONSISTENCY_MODEL,
  FakeRuleConsistencyJudge,
  fakeUsage,
} from "./fake/judge.js";
export { redactSecrets, SECRET_PLACEHOLDER, type RedactionResult } from "./secrets.js";
export { AiOutputError, type AiOutputErrorReason, type AiUsage } from "./usage.js";
export {
  AnthropicClaudeMdRuleJudge,
  CLAUDE_MD_CONSISTENCY_EFFORT,
} from "./anthropic/claude-md-consistency.js";
export type {
  ClaudeMdRuleConflict,
  ClaudeMdRuleInput,
  ClaudeMdRuleJudge,
  ClaudeMdRuleVerdict,
} from "./claude-md-consistency/judge.js";
export {
  buildClaudeMdConsistencyMessage,
  CLAUDE_MD_CONSISTENCY_EXPLANATION_MAX,
  CLAUDE_MD_CONSISTENCY_MAX_CHARS,
  CLAUDE_MD_CONSISTENCY_MAX_RULES,
  CLAUDE_MD_CONSISTENCY_PROMPT_VERSION,
  CLAUDE_MD_CONSISTENCY_SYSTEM_PROMPT,
  ruleKey,
} from "./claude-md-consistency/prompt.v1.js";
export {
  FAKE_AI_CLAUDE_MD_CONFLICTS,
  FAKE_CLAUDE_MD_CONSISTENCY_MODEL,
  FakeClaudeMdRuleJudge,
} from "./fake/claude-md-judge.js";
export {
  AnthropicSpecConflictJudge,
  SPEC_CONFLICT_EFFORT,
  SPEC_CONFLICT_REQUEST_OPTIONS,
} from "./anthropic/spec-conflict.js";
export type {
  SpecConflict,
  SpecConflictInput,
  SpecConflictJudge,
  SpecConflictSubject,
  SpecConflictVerdict,
} from "./spec-conflict/judge.js";
export {
  buildSpecConflictMessage,
  SPEC_CONFLICT_EXPLANATION_MAX,
  SPEC_CONFLICT_MAX_RULES,
  SPEC_CONFLICT_PROMPT_VERSION,
  SPEC_CONFLICT_SYSTEM_PROMPT,
  specConflictRuleKey,
} from "./spec-conflict/prompt.v1.js";
export { AnthropicFeedbackConflictJudge } from "./anthropic/feedback-conflict.js";
export {
  hasNothingToJudge,
  NO_SCOPE_CHANGE,
  type ChunkForJudgment,
  type CriterionForJudgment,
  type DocumentConflict,
  type FeedbackConflictInput,
  type FeedbackConflictJudge,
  type FeedbackConflictVerdict,
  type ScopeChangeVerdict,
} from "./feedback-conflict/judge.js";
export {
  buildFeedbackConflictMessage,
  FEEDBACK_CONFLICT_CHUNK_KEYS,
  FEEDBACK_CONFLICT_MAX_CHUNKS,
  FEEDBACK_CONFLICT_PROMPT_VERSION,
  FEEDBACK_CONFLICT_SYSTEM_PROMPT,
  feedbackConflictChunkKey,
} from "./feedback-conflict/prompt.v1.js";
export {
  FAKE_AI_FEEDBACK_CONFLICTS,
  FAKE_FEEDBACK_CONFLICT_MODEL,
  FakeFeedbackConflictJudge,
} from "./fake/feedback-judge.js";
export {
  FAKE_AI_SPEC_CONFLICTS,
  FAKE_SPEC_CONFLICT_MODEL,
  FakeSpecConflictJudge,
} from "./fake/spec-judge.js";
