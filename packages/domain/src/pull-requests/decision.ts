// Eventos do PR da tarefa (RF-024; feature 014, ADR-0018). Pura: o worker a chama com a tarefa travada e grava
// o estado do PR, a transição e o evento na mesma transação. Decide sempre pelo estado atual: uma entrega
// repetida ou fora de ordem não desfaz nada.
import type { IssueState } from "../integrations/status-mapping.js";
import { decideTransition } from "../workflow/state-machine.js";

export const PULL_REQUEST_STATES = [
  "draft",
  "ready_for_review",
  "changes_requested",
  "approved",
  "merged",
  "closed",
] as const;
export type PullRequestState = (typeof PULL_REQUEST_STATES)[number];

/** Estados de um PR aberto no fornecedor. */
export const OPEN_PULL_REQUEST_STATES: readonly PullRequestState[] = [
  "draft",
  "ready_for_review",
  "changes_requested",
  "approved",
];

export type PullRequestEvent =
  | { type: "merged" }
  | { type: "closed" }
  /** `draft`: como o PR voltou no fornecedor. */
  | { type: "reopened"; draft: boolean }
  | { type: "review_approved" }
  | { type: "changes_requested" };

/** `reason` do `issue.transitioned` de uma transição vinda de um evento do PR. */
export type PullRequestTransitionReason = "merged" | "merged_outside_review" | "pr_closed_unmerged";

export interface PullRequestEventDecision {
  /** Falso: o evento não muda nada (PR já encerrado, entrega repetida, revisão que não se aplica). */
  handled: boolean;
  /** Novo estado do PR; nulo = fica como está. */
  pullRequestState: PullRequestState | null;
  transition: { to: IssueState; reason: PullRequestTransitionReason } | null;
  /** Mudanças pedidas com a tarefa em `in_code_review`: a revisão é lida e julgada (D10). */
  judgeReview: boolean;
  /**
   * Mudanças pedidas fora de `in_code_review`, ou com outro pedido do revisor ainda pendente de aplicação: a
   * revisão fica pendente no PR, sem virar feedback (P5).
   */
  pendingReview: boolean;
}

const UNHANDLED: PullRequestEventDecision = {
  handled: false,
  pullRequestState: null,
  transition: null,
  judgeReview: false,
  pendingReview: false,
};

const handled = (over: Partial<PullRequestEventDecision>): PullRequestEventDecision => ({
  ...UNHANDLED,
  handled: true,
  ...over,
});

export function decidePullRequestEvent(input: {
  event: PullRequestEvent;
  issueState: IssueState;
  pullRequestState: PullRequestState;
  /** A tarefa tem um pedido aceito do revisor que ainda não virou versão da spec. */
  reviewerFeedbackPending?: boolean;
}): PullRequestEventDecision {
  const { event, issueState, pullRequestState } = input;
  // Mergeado é definitivo.
  if (pullRequestState === "merged") return UNHANDLED;
  const webhook = (to: IssueState) =>
    decideTransition({ from: issueState, to, actor: { type: "webhook" } }).ok;

  switch (event.type) {
    case "merged":
      return handled({
        pullRequestState: "merged",
        transition: webhook("done")
          ? {
              to: "done",
              reason: issueState === "in_code_review" ? "merged" : "merged_outside_review",
            }
          : null,
      });
    case "closed":
      if (pullRequestState === "closed") return UNHANDLED;
      return handled({
        pullRequestState: "closed",
        transition:
          issueState === "in_code_review"
            ? { to: "escalated", reason: "pr_closed_unmerged" }
            : null,
      });
    case "reopened":
      if (pullRequestState !== "closed") return UNHANDLED;
      return handled({ pullRequestState: event.draft ? "draft" : "ready_for_review" });
    case "review_approved":
      // Só durante a revisão: fora dela o dev ainda corrige o que foi pedido, ou o PR é draft.
      if (issueState !== "in_code_review" || pullRequestState === "closed") return UNHANDLED;
      return handled({ pullRequestState: "approved" });
    case "changes_requested":
      if (pullRequestState === "closed") return UNHANDLED;
      if (issueState === "in_code_review" && !input.reviewerFeedbackPending) {
        return handled({ pullRequestState: "changes_requested", judgeReview: true });
      }
      return handled({
        // O PR ainda em draft continua draft: é o estado que o checkpoint 3 espera.
        pullRequestState: pullRequestState === "draft" ? "draft" : "changes_requested",
        pendingReview: true,
      });
  }
}

/**
 * O dev pode levar a tarefa de `in_code_review` de volta a `implementing` (2026-12-19): só depois de o revisor
 * pedir mudanças. Vale o PR em `changes_requested` ou um pedido aceito que ainda espera o delta (outro revisor
 * pode ter aprovado o PR depois).
 */
export function reviewAllowsImplementation(input: {
  /** Nulo: a tarefa não tem PR. */
  pullRequestState: PullRequestState | null;
  reviewerFeedbackPending: boolean;
}): boolean {
  return input.pullRequestState === "changes_requested" || input.reviewerFeedbackPending;
}
