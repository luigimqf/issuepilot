// PR, checkpoints 2 e 3 e eventos do GitHub (feature 014; ADR-0018).
import { describe, expect, it } from "vitest";
import {
  approvedGateCommit,
  decideImplementationApproval,
  decidePullRequestApproval,
  decidePullRequestEvent,
  reviewAllowsImplementation,
  ISSUE_STATES,
  type GateRunRecord,
  type IssueState,
  type PullRequestState,
} from "../src/index.js";

const run = (over: Partial<GateRunRecord>): GateRunRecord => ({
  agent: "test_runner",
  result: "passed",
  cycle: 1,
  iteration: 1,
  commitSha: "a".repeat(40),
  ...over,
});
const AGENTS = ["test_runner", "code_reviewer", "security_auditor", "acceptance_verifier"] as const;
const round = { cycle: 1, iteration: 1 };

describe("approvedGateCommit", () => {
  it("o commit dos quatro gates aprovados da rodada", () => {
    const runs = AGENTS.map((agent) => run({ agent }));
    expect(approvedGateCommit(runs, round)).toBe("a".repeat(40));
  });

  it("nulo com gate faltando, com falha, ou em rodada sem resultado", () => {
    expect(
      approvedGateCommit(
        AGENTS.slice(0, 3).map((agent) => run({ agent })),
        round,
      ),
    ).toBeNull();
    const failed = AGENTS.map((agent) =>
      run({ agent, result: agent === "code_reviewer" ? "failed" : "passed" }),
    );
    expect(approvedGateCommit(failed, round)).toBeNull();
    expect(approvedGateCommit([], round)).toBeNull();
  });

  it("vale o commit mais recente: resultados de um commit anterior não contam", () => {
    const old = AGENTS.map((agent) => run({ agent }));
    const fresh = AGENTS.slice(0, 2).map((agent) => run({ agent, commitSha: "b".repeat(40) }));
    expect(approvedGateCommit([...old, ...fresh], round)).toBeNull();
  });
});

describe("checkpoint 2 (aprovação da implementação)", () => {
  const base = {
    state: "impl_review" as IssueState,
    currentVersion: 2,
    specVersion: 2,
    approvedCommitSha: "a".repeat(40),
    feedbackPending: false,
    alreadyApproved: false,
  };

  it("aprova a versão atual em impl_review, com os gates aprovados", () => {
    expect(decideImplementationApproval(base)).toEqual({ ok: true, alreadyApproved: false });
    expect(decideImplementationApproval({ ...base, alreadyApproved: true })).toEqual({
      ok: true,
      alreadyApproved: true,
    });
  });

  it("recusas, nesta ordem: estado, versão, feedback não aplicado (P7)", () => {
    expect(decideImplementationApproval({ ...base, state: "spec_review", specVersion: 1 })).toEqual(
      { ok: false, error: "invalid_state" },
    );
    expect(decideImplementationApproval({ ...base, currentVersion: null })).toEqual({
      ok: false,
      error: "invalid_state",
    });
    expect(decideImplementationApproval({ ...base, approvedCommitSha: null })).toEqual({
      ok: false,
      error: "invalid_state",
    });
    expect(
      decideImplementationApproval({ ...base, specVersion: 1, feedbackPending: true }),
    ).toEqual({ ok: false, error: "stale", currentVersion: 2 });
    expect(decideImplementationApproval({ ...base, feedbackPending: true })).toEqual({
      ok: false,
      error: "feedback_pending",
    });
  });
});

describe("checkpoint 3 (pronto para revisão)", () => {
  const base = {
    state: "pr_draft" as IssueState,
    currentVersion: 2,
    specVersion: 2,
    pullRequestState: "draft" as PullRequestState | null,
    approvedCommitSha: "a".repeat(40),
    headSha: "a".repeat(40),
  };

  it("aprova com o PR aberto e o head no commit dos gates", () => {
    expect(decidePullRequestApproval(base)).toEqual({ ok: true });
    // O PR já marcado como pronto no GitHub, à mão, não impede.
    expect(decidePullRequestApproval({ ...base, pullRequestState: "ready_for_review" })).toEqual({
      ok: true,
    });
  });

  it("recusas: estado, PR ausente ou encerrado, versão e commits sem gates (P6)", () => {
    expect(decidePullRequestApproval({ ...base, state: "impl_review" })).toEqual({
      ok: false,
      error: "invalid_state",
    });
    for (const pullRequestState of [null, "closed", "merged"] as const) {
      expect(
        decidePullRequestApproval({ ...base, pullRequestState }),
        String(pullRequestState),
      ).toEqual({ ok: false, error: "invalid_state" });
    }
    expect(decidePullRequestApproval({ ...base, specVersion: 1 })).toEqual({
      ok: false,
      error: "stale",
      currentVersion: 2,
    });
    expect(decidePullRequestApproval({ ...base, headSha: "b".repeat(40) })).toEqual({
      ok: false,
      error: "unevaluated_commits",
    });
    expect(decidePullRequestApproval({ ...base, approvedCommitSha: null })).toEqual({
      ok: false,
      error: "unevaluated_commits",
    });
  });
});

describe("eventos do PR", () => {
  const decide = (
    type: "merged" | "closed" | "review_approved" | "changes_requested",
    issueState: IssueState,
    pullRequestState: PullRequestState = "ready_for_review",
  ) => decidePullRequestEvent({ event: { type }, issueState, pullRequestState });

  it("merge em in_code_review conclui a tarefa", () => {
    expect(decide("merged", "in_code_review")).toEqual({
      handled: true,
      pullRequestState: "merged",
      transition: { to: "done", reason: "merged" },
      judgeReview: false,
      pendingReview: false,
    });
  });

  it("merge fora da revisão conclui a tarefa nos estados em que o PR existe (P4)", () => {
    const outside: IssueState[] = [
      ...(["pr_draft", "implementing", "quality_check"] as const),
      ...(["impl_review", "escalated", "needs_info"] as const),
    ];
    for (const state of ISSUE_STATES) {
      const decision = decide("merged", state, "changes_requested");
      expect(decision.pullRequestState, state).toBe("merged");
      if (state === "in_code_review") continue;
      expect(decision.transition, state).toEqual(
        outside.includes(state) ? { to: "done", reason: "merged_outside_review" } : null,
      );
    }
  });

  it("fechado sem merge: escala em in_code_review; fora dela, só o PR muda", () => {
    expect(decide("closed", "in_code_review")).toMatchObject({
      pullRequestState: "closed",
      transition: { to: "escalated", reason: "pr_closed_unmerged" },
    });
    for (const state of ["pr_draft", "implementing", "impl_review", "escalated"] as const) {
      expect(decide("closed", state, "draft"), state).toMatchObject({
        handled: true,
        pullRequestState: "closed",
        transition: null,
      });
    }
  });

  it("PR já encerrado: nada mais muda (entrega repetida ou fora de ordem)", () => {
    for (const type of ["merged", "closed", "review_approved", "changes_requested"] as const) {
      expect(decide(type, "done", "merged"), type).toMatchObject({ handled: false });
    }
    expect(decide("closed", "escalated", "closed")).toMatchObject({ handled: false });
    expect(decide("changes_requested", "escalated", "closed")).toMatchObject({ handled: false });
    // O merge de um PR dado como fechado ainda vale (reaberto e mergeado sem a entrega do meio).
    expect(decide("merged", "escalated", "closed")).toMatchObject({
      handled: true,
      pullRequestState: "merged",
      transition: { to: "done", reason: "merged_outside_review" },
    });
  });

  it("reaberto: volta a draft ou a pronto, conforme o GitHub, sem mover a tarefa", () => {
    const reopened = (draft: boolean, pullRequestState: PullRequestState) =>
      decidePullRequestEvent({
        event: { type: "reopened", draft },
        issueState: "escalated",
        pullRequestState,
      });
    expect(reopened(true, "closed")).toMatchObject({
      handled: true,
      pullRequestState: "draft",
      transition: null,
    });
    expect(reopened(false, "closed")).toMatchObject({ pullRequestState: "ready_for_review" });
    expect(reopened(false, "draft")).toMatchObject({ handled: false });
  });

  it("aprovação do revisor: o PR fica approved e a tarefa não se move", () => {
    for (const pullRequestState of ["ready_for_review", "changes_requested", "approved"] as const) {
      expect(decide("review_approved", "in_code_review", pullRequestState)).toEqual({
        handled: true,
        pullRequestState: "approved",
        transition: null,
        judgeReview: false,
        pendingReview: false,
      });
    }
    // Fora da revisão (o dev ainda corrige o que outro revisor pediu, ou o PR é draft): nada muda.
    expect(decide("review_approved", "implementing", "changes_requested")).toMatchObject({
      handled: false,
    });
    expect(decide("review_approved", "pr_draft", "draft")).toMatchObject({ handled: false });
  });

  it("mudanças pedidas em in_code_review: a revisão é lida e julgada", () => {
    expect(decide("changes_requested", "in_code_review")).toEqual({
      handled: true,
      pullRequestState: "changes_requested",
      transition: null,
      judgeReview: true,
      pendingReview: false,
    });
  });

  it("mudanças pedidas com outro pedido do revisor ainda pendente: revisão pendente no PR, sem julgar", () => {
    expect(
      decidePullRequestEvent({
        event: { type: "changes_requested" },
        issueState: "in_code_review",
        pullRequestState: "changes_requested",
        reviewerFeedbackPending: true,
      }),
    ).toEqual({
      handled: true,
      pullRequestState: "changes_requested",
      transition: null,
      judgeReview: false,
      pendingReview: true,
    });
  });

  it("o dev só volta de in_code_review a implementing com mudanças pedidas", () => {
    const allows = (pullRequestState: PullRequestState | null, reviewerFeedbackPending = false) =>
      reviewAllowsImplementation({ pullRequestState, reviewerFeedbackPending });
    expect(allows("changes_requested")).toBe(true);
    // O PR foi aprovado por outro revisor, mas o pedido aceito ainda espera o delta.
    expect(allows("approved", true)).toBe(true);
    for (const state of [
      "ready_for_review",
      "approved",
      "merged",
      "closed",
      "draft",
      null,
    ] as const) {
      expect(allows(state), String(state)).toBe(false);
    }
  });

  it("mudanças pedidas fora de in_code_review: revisão pendente no PR, sem feedback (P5)", () => {
    expect(decide("changes_requested", "implementing", "changes_requested")).toEqual({
      handled: true,
      pullRequestState: "changes_requested",
      transition: null,
      judgeReview: false,
      pendingReview: true,
    });
    // O PR ainda em draft continua draft: é o estado que o checkpoint 3 espera.
    expect(decide("changes_requested", "pr_draft", "draft")).toMatchObject({
      pullRequestState: "draft",
      pendingReview: true,
      judgeReview: false,
    });
  });
});
