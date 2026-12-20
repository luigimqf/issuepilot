// Interfaces IssueTrackerProvider, GitProvider, WebhookHandler, IdentityProvider e adapters.
export { createIdentityProvider } from "./identity/factory.js";
export {
  encodeFakeSessionToken,
  FakeIdentityProvider,
  fakeOrganizationId,
  type FakeSessionClaims,
} from "./identity/fake.js";
export type {
  IdentityProvider,
  IdentitySession,
  IdentityUser,
} from "./identity/identity-provider.js";
export { WorkOSIdentityProvider, type WorkOSConfig } from "./identity/workos.js";
export {
  AwsKmsMasterKeyProvider,
  createMasterKeyProvider,
  LazyMasterKeyProvider,
  LocalMasterKeyProvider,
  masterKeyConfigFromEnv,
  type AwsKmsConfig,
  type KmsClientLike,
  type MasterKeyConfig,
} from "./crypto/master-keys.js";
export {
  CredentialVault,
  openBytes,
  sealBytes,
  type DataKeyStore,
  type GeneratedDataKey,
  type MasterKeyProvider,
  type StoredDataKey,
} from "./crypto/vault.js";
export {
  INTEGRATION_ERROR_CODES,
  IntegrationError,
  isIntegrationError,
  type IntegrationErrorCode,
} from "./errors.js";
export { GITHUB_REQUIRED_PERMISSIONS, JIRA_REQUIRED_SCOPES } from "./required-access.js";
export type {
  GitAuthProvider,
  GitInstallation,
  IssueTrackerAuthProvider,
  IssueTrackerSite,
  OAuthTokens,
} from "./auth/integration-auth-provider.js";
export type { ExternalAccount, UserAccountLinker } from "./auth/user-account-linker.js";
export { JIRA_ACCOUNT_LINK_SCOPE, JiraAccountLinker } from "./jira/jira-account-linker.js";
export type {
  IssueFilters,
  IssueTrackerConnection,
  IssueTrackerProvider,
  IssueTrackerProviderFactory,
  RegisteredWebhooks,
  TemplateValidation,
  TrackerComment,
  TrackerIssue,
  TrackerStatus,
  TrackerStatusCategory,
  TrackerUser,
} from "./issue-tracker/issue-tracker-provider.js";
export { TRACKER_COMMENTS_DEFAULT_LIMIT } from "./issue-tracker/issue-tracker-provider.js";
export { markdownSections, missingMarkdownSections } from "./issue-tracker/template-sections.js";
export type {
  GitConnection,
  GitFile,
  GitProvider,
  GitProviderFactory,
  GitRepository,
  PullRequest,
  PullRequestReview,
  ReviewComment,
  ReviewStatus,
} from "./git/git-provider.js";
export type {
  IncomingWebhook,
  WebhookEvent,
  WebhookHandler,
  WebhookRejection,
  WebhookVerification,
} from "./webhooks/webhook-handler.js";
export { TRACKER_OPT_IN_LABEL } from "./webhooks/webhook-handler.js";
export {
  FAKE_GITHUB_ACCOUNT,
  FAKE_GITHUB_COMMITS,
  FAKE_GITHUB_REPOSITORIES,
  FAKE_JIRA_SECOND_SITE,
  FAKE_JIRA_SITE,
  FAKE_CLAUDE_MD_PUBLIC_ROUTES,
  FAKE_JIRA_STATUSES,
  FakeGitAuthProvider,
  FakeGitProvider,
  FakeIntegrations,
  FakeIntegrationsState,
  FakeIssueTracker,
  FakeIssueTrackerAuthProvider,
  FakeUserAccountLinker,
  type FakeIntegrationsOptions,
  type FakeWebhook,
  fakeLinkAccountName,
} from "./fake/fake-integrations.js";
export {
  FakeGithubSharedStore,
  type FakeGithubFailure,
  type FakePullRequest,
  type FakeReview,
  type FakeReviewComment,
} from "./fake/fake-github-shared-store.js";
export {
  FAKE_JIRA_DEFAULT_SPACE,
  FakeJiraSharedStore,
  type FakeJiraComment,
} from "./fake/fake-jira-shared-store.js";
export {
  DEFAULT_TIMEOUT_MS,
  errorCodeForStatus,
  HttpClient,
  type FetchLike,
  type HttpOptions,
} from "./http.js";
export {
  ATLASSIAN_API_URL,
  ATLASSIAN_AUTH_URL,
  JiraAuthProvider,
  type JiraAuthConfig,
} from "./jira/jira-auth.js";
export { adfToText, textToAdf, type AdfDoc, type AdfNode } from "./jira/adf.js";
export { assignedIssuesJql, jiraProjectFilter, jqlValue } from "./jira/jql.js";
export {
  JIRA_WEBHOOK_EVENTS,
  JIRA_WEBHOOK_TTL_MS,
  JiraIssueTracker,
  JiraIssueTrackerFactory,
  type JiraIssueTrackerOptions,
} from "./jira/jira-issue-tracker.js";
export { JiraWebhookHandler, type JiraWebhookHandlerConfig } from "./jira/jira-webhook-handler.js";
export {
  GITHUB_API_URL,
  GITHUB_URL,
  GithubApp,
  type GithubAppConfig,
} from "./github/github-app.js";
export {
  flattenPermissions,
  GithubAuthProvider,
  type GithubAuthConfig,
} from "./github/github-auth.js";
export { GithubGitProvider, GithubGitProviderFactory } from "./github/github-git-provider.js";
export { GithubWebhookHandler } from "./github/github-webhook-handler.js";
export {
  createIntegrationProviders,
  FAKE_JIRA_CLIENT_ID,
  FAKE_WEBHOOK_SECRETS,
  githubCallbackUrl,
  type IntegrationProviders,
  type IntegrationsEnv,
} from "./factory.js";
export {
  freshJiraAccessToken,
  JIRA_TOKEN_REFRESH_MARGIN_MS,
  jiraAccessTokenFor,
  toJiraCredentials,
  type IntegrationCredentialStore,
  type JiraAccessTokenDeps,
  type JiraCredentialAccess,
  type JiraCredentials,
  type StoredIntegrationCredentials,
} from "./jira/jira-access-token.js";
export {
  jiraWebhookLockKey,
  withJiraWebhookLock,
  withRedisLock,
  type RedisLockClient,
  type RedisLockOptions,
} from "./jira/jira-webhook-lock.js";
export {
  jiraMatchedWebhookIds,
  jiraWebhookUrl,
  syncJiraWebhook,
  type JiraWebhookIntegration,
  type JiraWebhookStore,
  type JiraWebhookSyncDeps,
  type JiraWebhookSyncResult,
} from "./jira/jira-webhook-sync.js";
