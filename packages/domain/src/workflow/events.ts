// Eventos de domínio da feature 009 (contracts/modelo-de-dados.md › DomainEvent).

export type WorkflowEventType =
  | "issue.transitioned"
  | "issue.external_synced"
  | "issue.external_sync_failed"
  | "issue.external_change_detected"
  | "issue.comment_requested"
  | "issue.comment_posted"
  | "issue.comment_failed";

/** Ator `system` dos jobs do worker (`actor_id`). */
export const WORKFLOW_SYSTEM_ACTORS = {
  sync: "worker:issue.sync",
  comment: "worker:issue.comment",
  timeout: "worker:issues.spec_generating.timeout",
} as const;
