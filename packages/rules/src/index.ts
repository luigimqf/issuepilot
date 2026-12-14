// Motor de regras e checagem de conflito.
export {
  checkRuleConsistency,
  RULE_CONSISTENCY_BATCH_SIZE,
  type RuleConsistencyDeps,
  type RuleConsistencyResult,
} from "./consistency.js";
export { EXAMPLE_RULES, type ExampleRule } from "./examples.js";
export { seedExampleRules, type SeedExampleRulesResult } from "./seed.js";
export {
  suggestRulesFromDocument,
  type RuleSuggestionDeps,
  type RuleSuggestionOutcome,
  type RuleSuggestionSkipReason,
} from "./suggestion.js";
export {
  checkRepositoryClaudeMd,
  checkRuleAgainstClaudeMd,
  CLAUDE_MD_CONSISTENCY_BATCH_SIZE,
  type ClaudeMdConsistencyDeps,
  type ClaudeMdRepositoryCheckResult,
  type ClaudeMdRuleCheckResult,
} from "./claude-md-consistency.js";
export {
  checkRuleConflict,
  RULE_CONFLICT_BATCH_SIZE,
  ruleConflictCacheKey,
  type RuleConflictCache,
  type RuleConflictDeps,
} from "./spec-conflict.js";
export {
  checkFeedbackConflict,
  feedbackConflictCacheKey,
  type FeedbackChunkSearch,
  type FeedbackConflictDeps,
} from "./feedback-conflict.js";
