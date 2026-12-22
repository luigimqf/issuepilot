// Tipos de evento que `appendEvent` aceita (feature 015, ADR-0019). `packages/db` não depende de
// `packages/domain`: a lista é a mesma de `DOMAIN_EVENT_TYPES`, e um teste da API (`catalog-parity.test.ts`)
// confere as duas. Tipo novo entra nos três lugares (domínio, contracts e aqui) e na tabela da spec 015.

export const EVENT_TYPES = [
  "tenant.created",
  "tenant.status_changed",
  "tenant.settings_updated",
  "invitation.created",
  "invitation.revoked",
  "invitation.accepted",
  "role.assigned",
  "role.unassigned",
  "user.deactivated",
  "user.reactivated",
  "user.issue_tracker_account_linked",
  "user.issue_tracker_account_unlinked",
  "user.issue_tracker_account_updated",
  "cli_token.issued",
  "cli_token.revoked",
  "integration.connected",
  "integration.disconnected",
  "integration.status_changed",
  "status_mapping.updated",
  "project.created",
  "project.updated",
  "project.archived",
  "project.unarchived",
  "repository.linked",
  "repository.unlinked",
  "repository.claude_md_checked",
  "company_profile.updated",
  "project_profile.updated",
  "repository_profile.updated",
  "repository_profile.removed",
  "issue_template.created",
  "issue_template.updated",
  "issue_template.deleted",
  "rule.version_created",
  "rule.approved",
  "rule.rejected",
  "rule.archived",
  "knowledge.document_uploaded",
  "knowledge.document_indexed",
  "knowledge.document_ingestion_failed",
  "knowledge.document_archived",
  "issue.imported",
  "issue.intake_skipped",
  "issue.dor_validated",
  "issue.opt_in_label_removed",
  "issue.transitioned",
  "issue.external_synced",
  "issue.external_sync_failed",
  "issue.external_change_detected",
  "issue.comment_requested",
  "issue.comment_posted",
  "issue.comment_failed",
  "spec.version_created",
  "checkpoint.approved",
  "feedback.submitted",
  "override.requested",
  "override.decided",
  "scope_change.decided",
  "plan_task.completed",
  "plan_task.reverted",
  "gate.recorded",
  "pull_request.opened",
  "pull_request.reused",
  "pull_request.ready_for_review",
  "pull_request.review_submitted",
  "pull_request.merged",
  "pull_request.closed",
  "pull_request.reopened",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

/** Eventos de projeto e de repositório gravados sem `project_id` antes da 015 (o projeto está no payload). */
export const PROJECT_PAYLOAD_EVENT_TYPES: readonly EventType[] = [
  "project.created",
  "project.updated",
  "project.archived",
  "project.unarchived",
  "repository.linked",
  "repository.unlinked",
  "repository.claude_md_checked",
];

/** Papel atribuído ou removido: só para o tenant inteiro, mesmo com `project_id` (spec 015). */
export const TENANT_ONLY_EVENT_TYPES: readonly EventType[] = ["role.assigned", "role.unassigned"];

/** Eventos de regra: sem projeto, o escopo de projeto também os enxerga. */
export const RULE_EVENT_TYPES: readonly EventType[] = [
  "rule.version_created",
  "rule.approved",
  "rule.rejected",
  "rule.archived",
];
