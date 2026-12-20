// Checkpoint 1 (RF-017; feature 011): o dev aprova o plano da versão que revisou. Pura: a API a chama com a
// tarefa travada e grava `specs.approved_version`, a transição e o `checkpoint.approved` na mesma transação.
import type { IssueState } from "../integrations/status-mapping.js";
import { OPEN_PULL_REQUEST_STATES, type PullRequestState } from "../pull-requests/decision.js";

export type PlanApprovalDecision =
  | { ok: true }
  /** A tarefa não está em `spec_review` (ou não tem spec): não há o que aprovar. */
  | { ok: false; error: "invalid_state" }
  /** A versão revisada não é a atual: outra sessão salvou uma mais nova. */
  | { ok: false; error: "stale"; currentVersion: number };

export function decidePlanApproval(input: {
  state: IssueState;
  /** Versão atual da spec; nulo se a tarefa não tem spec. */
  currentVersion: number | null;
  /** Versão que o dev revisou. */
  specVersion: number;
}): PlanApprovalDecision {
  if (input.state !== "spec_review" || input.currentVersion === null) {
    return { ok: false, error: "invalid_state" };
  }
  if (input.specVersion !== input.currentVersion) {
    return { ok: false, error: "stale", currentVersion: input.currentVersion };
  }
  return { ok: true };
}

// ── Checkpoint 2 (feature 014; ADR-0018) ──

export type ImplementationApprovalDecision =
  /** `alreadyApproved`: a aprovação já vale neste ciclo de gates; nada a gravar. */
  | { ok: true; alreadyApproved: boolean }
  | { ok: false; error: "invalid_state" | "feedback_pending" }
  | { ok: false; error: "stale"; currentVersion: number };

/**
 * O dev aprova a implementação: a tarefa em `impl_review`, com a rodada de gates aprovada, na versão atual da
 * spec e sem feedback liberado à espera da versão que o aplica (P7). A aprovação não transiciona: quem leva a
 * tarefa a `pr_draft` é a abertura do PR.
 */
export function decideImplementationApproval(input: {
  state: IssueState;
  currentVersion: number | null;
  specVersion: number;
  /** Commit dos quatro gates aprovados da última iteração do ciclo; nulo sem rodada aprovada. */
  approvedCommitSha: string | null;
  feedbackPending: boolean;
  alreadyApproved: boolean;
}): ImplementationApprovalDecision {
  if (
    input.state !== "impl_review" ||
    input.currentVersion === null ||
    input.approvedCommitSha === null
  ) {
    return { ok: false, error: "invalid_state" };
  }
  if (input.specVersion !== input.currentVersion) {
    return { ok: false, error: "stale", currentVersion: input.currentVersion };
  }
  if (input.feedbackPending) return { ok: false, error: "feedback_pending" };
  return { ok: true, alreadyApproved: input.alreadyApproved };
}

// ── Checkpoint 3 (feature 014) ──

export type PullRequestApprovalDecision =
  | { ok: true }
  | { ok: false; error: "invalid_state" | "unevaluated_commits" }
  | { ok: false; error: "stale"; currentVersion: number };

/**
 * O dev marca o PR como pronto para revisão: a tarefa em `pr_draft`, com o PR aberto, e o head da branch no
 * fornecedor ainda no commit que passou pelos gates (P6).
 */
export function decidePullRequestApproval(input: {
  state: IssueState;
  currentVersion: number | null;
  specVersion: number;
  /** Estado do PR da tarefa; nulo se ela não tem PR. */
  pullRequestState: PullRequestState | null;
  approvedCommitSha: string | null;
  /** Head da branch no fornecedor. */
  headSha: string | null;
}): PullRequestApprovalDecision {
  if (
    input.state !== "pr_draft" ||
    input.currentVersion === null ||
    input.pullRequestState === null ||
    !OPEN_PULL_REQUEST_STATES.includes(input.pullRequestState)
  ) {
    return { ok: false, error: "invalid_state" };
  }
  if (input.specVersion !== input.currentVersion) {
    return { ok: false, error: "stale", currentVersion: input.currentVersion };
  }
  if (input.approvedCommitSha === null || input.headSha !== input.approvedCommitSha) {
    return { ok: false, error: "unevaluated_commits" };
  }
  return { ok: true };
}
