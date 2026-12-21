// Catálogo dos tipos de evento de domínio (feature 015, ADR-0019): a lista única do que pode ser gravado em
// `domain_events`. Existe também em `packages/contracts` (`AUDIT_EVENT_TYPES`, com o rótulo de cada um); um teste
// da API confere que as duas listas são iguais. Tipo novo entra aqui, lá e na tabela de rótulos da spec 015.

export const DOMAIN_EVENT_TYPES = [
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

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

export const isDomainEventType = (value: string): value is DomainEventType =>
  (DOMAIN_EVENT_TYPES as readonly string[]).includes(value);

/** Só existe no histórico anterior à feature 016 (o Admin informava a conta); nenhum código o grava mais. */
export const HISTORICAL_EVENT_TYPES: readonly DomainEventType[] = [
  "user.issue_tracker_account_updated",
];

/**
 * Eventos de projeto e de repositório que, antes da feature 015, eram gravados sem `project_id`: o projeto está
 * só em `payload.projectId`. A leitura da auditoria usa o payload nessas linhas (a tabela é append-only).
 */
export const PROJECT_PAYLOAD_EVENT_TYPES: readonly DomainEventType[] = [
  "project.created",
  "project.updated",
  "project.archived",
  "project.unarchived",
  "repository.linked",
  "repository.unlinked",
  "repository.claude_md_checked",
];

/**
 * Eventos de usuário que gravam `project_id` quando o papel é de um projeto: mesmo assim ficam só para quem tem
 * `audit.read` no tenant inteiro (spec 015, decisão de 2026-12-21).
 */
export const TENANT_ONLY_EVENT_TYPES: readonly DomainEventType[] = [
  "role.assigned",
  "role.unassigned",
];

/** Eventos de regra: sem projeto, são os únicos que o escopo de projeto também enxerga (spec 015, P4). */
export const RULE_EVENT_TYPES: readonly DomainEventType[] = [
  "rule.version_created",
  "rule.approved",
  "rule.rejected",
  "rule.archived",
];
