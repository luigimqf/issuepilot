export {
  createDbClient,
  enterTenant,
  type CliTokenLookup,
  type Database,
  type DbClient,
  type IntegrationRef,
  type IssueRef,
  type JiraIntegrationLookup,
  type KnowledgeSweepEntry,
  type KnowledgeSweepOptions,
  type LoginUserLookup,
  type TenantLookup,
  type Tx,
  type UserTenantLookup,
} from "./client.js";
export { appendEvent, type AppendEventInput } from "./events.js";
export {
  EVENT_TYPES,
  PROJECT_PAYLOAD_EVENT_TYPES,
  RULE_EVENT_TYPES,
  TENANT_ONLY_EVENT_TYPES,
  type EventType,
} from "./event-types.js";
export { isForeignKeyViolation, isUniqueViolation } from "./errors.js";
export * as identityRepo from "./repositories/identity.js";
export type {
  AssignmentRow,
  InvitationRole,
  InvitationRow,
  RoleKey as DbRoleKey,
  RoleRow,
  TenantRow,
  UserRow,
} from "./repositories/identity.js";
export * as cliTokensRepo from "./repositories/cli-tokens.js";
export type { CliTokenRow } from "./repositories/cli-tokens.js";
export * as eventsRepo from "./repositories/events.js";
export type {
  AuditEventFilter,
  AuditEventRow,
  AuditVisibilityFilter,
  DomainEventRow,
} from "./repositories/events.js";
export * as projectsRepo from "./repositories/projects.js";
export type {
  ListProjectsOptions,
  ProjectPatch,
  ProjectRow,
  ProjectWithRepositories,
} from "./repositories/projects.js";
export * as repositoriesRepo from "./repositories/repositories.js";
export type {
  ClaudeMdCheckValues,
  ClaudeMdStatusValue,
  RepositoryRow,
} from "./repositories/repositories.js";
export * as webhookDeliveriesRepo from "./repositories/webhook-deliveries.js";
export type { WebhookDeliveryRow } from "./repositories/webhook-deliveries.js";
export * as pullRequestsRepo from "./repositories/pull-requests.js";
export type {
  PullRequestRow,
  PullRequestSave,
  PullRequestStateValue,
} from "./repositories/pull-requests.js";
export * as gateRunsRepo from "./repositories/gate-runs.js";
export type { GateRunInsert, GateRunRow } from "./repositories/gate-runs.js";
export * as specsRepo from "./repositories/specs.js";
export type {
  NewPlanTask,
  PlanTaskRow,
  SpecAcceptanceCriterion,
  SpecRow,
  SpecSources,
  SpecVersionInsert,
  SpecVersionRow,
  SpecView,
} from "./repositories/specs.js";
export * as feedbacksRepo from "./repositories/feedbacks.js";
export type {
  ConflictTargets,
  FeedbackConflictJson,
  FeedbackInsert,
  FeedbackRow,
  ScopeVerdictJson,
} from "./repositories/feedbacks.js";
export * as overridesRepo from "./repositories/overrides.js";
export type { OverrideInsert, OverrideRow, OverrideView } from "./repositories/overrides.js";
export * as scopeChangesRepo from "./repositories/scope-changes.js";
export type {
  ScopeChangeInsert,
  ScopeChangeRow,
  ScopeChangeView,
} from "./repositories/scope-changes.js";
export * as issuesRepo from "./repositories/issues.js";
export type {
  ApplyTransitionInput,
  ExternalSyncStatusValue,
  IssueInsert,
  IssueRow,
  SyncResult,
} from "./repositories/issues.js";
export * as integrationsRepo from "./repositories/integrations.js";
export type {
  IntegrationConnectValues,
  IntegrationKind as DbIntegrationKind,
  IntegrationPatch,
  IntegrationProvider as DbIntegrationProvider,
  IntegrationRow,
  IntegrationStatus as DbIntegrationStatus,
  IntegrationView,
  TenantDataKeyRow,
} from "./repositories/integrations.js";
export * as statusMappingsRepo from "./repositories/status-mappings.js";
export type {
  IssueStateValue,
  StatusMappingRow,
  StatusMappingValues,
} from "./repositories/status-mappings.js";
export * as companyProfilesRepo from "./repositories/company-profiles.js";
export type { CompanyProfileRow, CompanyProfileValues } from "./repositories/company-profiles.js";
export * as projectProfilesRepo from "./repositories/project-profiles.js";
export type { ProjectProfileRow, ProjectProfileValues } from "./repositories/project-profiles.js";
export * as issueTemplatesRepo from "./repositories/issue-templates.js";
export type {
  IssueTemplateFieldJson,
  IssueTemplateRow,
  IssueTypeValue,
} from "./repositories/issue-templates.js";
export * as repositoryProfilesRepo from "./repositories/repository-profiles.js";
export type {
  RepositoryProfileRow,
  RepositoryProfileValues,
} from "./repositories/repository-profiles.js";
export * as rulesRepo from "./repositories/rules.js";
export type {
  ListRulesOptions,
  NewRuleValues,
  RuleCategoryValue,
  RuleRow,
  RuleScopeTypeValue,
  RuleSeverityValue,
  RuleSourceDocument,
  RuleStatusValue,
  RuleVersionRow,
  RuleVersionView,
  RuleView,
} from "./repositories/rules.js";
export * as consistencyFindingsRepo from "./repositories/consistency-findings.js";
export type {
  ConsistencyFindingRow,
  ConsistencyKindValue,
  OpenRuleFinding,
} from "./repositories/consistency-findings.js";
export * as aiUsageRepo from "./repositories/ai-usage.js";
export type { AiOperationValue, AiUsageRow } from "./repositories/ai-usage.js";
export * as knowledgeRepo from "./repositories/knowledge.js";
export type {
  IngestionStatusValue,
  KnowledgeChunkHit,
  KnowledgeDocTypeValue,
  KnowledgeDocumentRow,
  KnowledgeDocumentScope,
  KnowledgeDocumentVersionRow,
  KnowledgeDocumentView,
  KnowledgeScopeTypeValue,
  KnowledgeSearchScope,
  KnowledgeVersionView,
  KnowledgeVersionWithDocument,
  ListKnowledgeDocumentsOptions,
  NewChunkValues,
  NewKnowledgeFile,
  SearchChunksOptions,
} from "./repositories/knowledge.js";
