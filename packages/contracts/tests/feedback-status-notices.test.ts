// Avisos do /issue-pilot:status a partir do feedback mais recente (spec 012 › "Avisos do status"). Desde
// 2026-12-17, a mudança de escopo recusada devolve a tarefa ao checkpoint de onde veio o feedback, e a nota
// precisa aparecer lá também.
import { describe, expect, it } from "vitest";
import { FEEDBACK_MESSAGES, feedbackStatusNotices, type Feedback } from "../src/index.js";

const po = {
  id: "01a2437e-c012-7d30-a36a-de47d3352afd",
  email: "bia@acme.test",
  name: "Bia",
  status: "active",
  issueTrackerAccountLinked: false,
} as const;

function rejectedScope(checkpoint: "plan" | "implementation", note: string | null): Feedback {
  return {
    id: "01a285a3-43a6-770c-aee6-deba3b3d9a09",
    checkpoint,
    source: "developer",
    author: null,
    body: "não precisa mandar e-mail de confirmação",
    outcome: "scope_change",
    conflicts: [],
    warningJustification: null,
    scopeChange: {
      id: "01a285a3-43aa-7b9d-808f-b03439b5cfb1",
      issueKey: "PAG-42",
      projectId: "01a247c5-055e-78f2-88b9-e6b3b8857e47",
      feedbackId: "01a285a3-43a6-770c-aee6-deba3b3d9a09",
      feedbackBody: "não precisa mandar e-mail de confirmação",
      checkpoint,
      affectedAcceptanceCriteria: ["AC-2"],
      explanation: "O AC-2 exige o e-mail.",
      status: "rejected",
      decidedBy: po,
      decidedAt: "2026-12-17T20:14:18.452Z",
      note,
      createdAt: "2026-12-17T20:13:19.142Z",
    },
    overrides: [],
    resultingSpecVersion: null,
    pendingApplication: false,
    createdAt: "2026-12-17T20:13:19.142Z",
  } as Feedback;
}

describe("feedbackStatusNotices — mudança de escopo recusada", () => {
  const notice = FEEDBACK_MESSAGES.statusScopeRejected("Bia", "o e-mail é exigência legal");

  it("aparece com a tarefa de volta ao checkpoint de onde veio o feedback", () => {
    for (const [checkpoint, state] of [
      ["plan", "spec_review"],
      ["implementation", "impl_review"],
    ] as const) {
      const latest = rejectedScope(checkpoint, "o e-mail é exigência legal");
      expect(feedbackStatusNotices({ key: "PAG-42", state, latest }), state).toEqual([notice]);
    }
  });

  it("aparece em needs_info (DoR falhando) e em ready", () => {
    for (const state of ["needs_info", "ready"]) {
      const latest = rejectedScope("implementation", "o e-mail é exigência legal");
      expect(feedbackStatusNotices({ key: "PAG-42", state, latest }), state).toEqual([notice]);
    }
  });

  it("some quando a tarefa segue adiante", () => {
    for (const [checkpoint, state] of [
      ["plan", "spec_approved"],
      ["plan", "impl_review"],
      ["implementation", "implementing"],
      ["implementation", "spec_review"],
    ] as const) {
      const latest = rejectedScope(checkpoint, null);
      expect(feedbackStatusNotices({ key: "PAG-42", state, latest }), state).toEqual([]);
    }
  });
});
