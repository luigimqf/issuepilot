// Eventos de domínio da feature 009 (contracts/modelo-de-dados.md › DomainEvent).

export type WorkflowEventType =
  | "issue.transitioned"
  | "issue.external_synced"
  | "issue.external_sync_failed"
  | "issue.external_change_detected"
  | "issue.comment_requested"
  | "issue.comment_posted"
  | "issue.comment_failed"
  // Feature 010 (entrada na pipeline e Definition of Ready).
  | "issue.imported"
  | "issue.dor_validated"
  | "issue.opt_in_label_removed"
  | "issue.intake_skipped"
  // Feature 013 (implementação e quality gates).
  | "plan_task.completed"
  | "plan_task.reverted"
  | "gate.recorded"
  // Features 011, 012 e 014: gravados desde então, entraram na união com o catálogo da 015.
  | "spec.version_created"
  | "checkpoint.approved"
  | "feedback.submitted"
  | "override.requested"
  | "override.decided"
  | "scope_change.decided"
  | "pull_request.opened"
  | "pull_request.reused"
  | "pull_request.ready_for_review"
  | "pull_request.review_submitted"
  | "pull_request.merged"
  | "pull_request.closed"
  | "pull_request.reopened";

/** Ator `system` dos jobs do worker (`actor_id`). */
export const WORKFLOW_SYSTEM_ACTORS = {
  sync: "worker:issue.sync",
  comment: "worker:issue.comment",
  timeout: "worker:issues.spec_generating.timeout",
  intake: "worker:issue.intake",
  /** A decisão da iteração de gates é da API, na gravação do quarto resultado (feature 013). */
  gates: "api:gates",
} as const;
