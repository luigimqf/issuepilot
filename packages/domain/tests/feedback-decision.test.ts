import { describe, expect, it } from "vitest";
import {
  canRequestOverride,
  decideFeedbackOutcome,
  decideOverride,
  decideReviewerFeedback,
  decideScopeChange,
  feedbackCheckpointOf,
  feedbackRelease,
  isFeedbackPendingApplication,
  planSpecSave,
  REVIEW_FEEDBACK_CUT_MARK,
  REVIEW_FEEDBACK_LIMIT,
  reviewFeedbackBody,
  type FeedbackConflictRecord,
  type IssueState,
} from "../src/index.js";

const blocker: FeedbackConflictRecord = {
  source: "rule",
  ruleVersionId: "rv-1",
  severity: "blocker",
  explanation: "Loga o CPF.",
};
const warning: FeedbackConflictRecord = {
  source: "rule",
  ruleVersionId: "rv-2",
  severity: "warning",
  explanation: "Dependência nova.",
};
const document: FeedbackConflictRecord = {
  source: "document",
  documentId: "doc-1",
  documentVersionId: "dv-2",
  severity: "blocker",
  explanation: "Envia o CPF a terceiros.",
};
const noScope = { detected: false, affectedAcceptanceCriteria: [], explanation: null };
const scope = {
  detected: true,
  affectedAcceptanceCriteria: ["AC-2"],
  explanation: "Remove o AC-2.",
};

describe("checkpoint do feedback", () => {
  it("só spec_review e impl_review recebem feedback do dev", () => {
    expect(feedbackCheckpointOf("spec_review")).toBe("plan");
    expect(feedbackCheckpointOf("impl_review")).toBe("implementation");
    for (const state of ["ready", "spec_generating", "implementing", "pr_draft", "done"] as const) {
      expect(feedbackCheckpointOf(state), state).toBeNull();
    }
  });
});

describe("decideFeedbackOutcome", () => {
  it("sem conflito e sem mudança de escopo: aceito", () => {
    expect(
      decideFeedbackOutcome({ conflicts: [], scopeChange: noScope, justification: null }),
    ).toEqual({
      outcome: "accepted",
    });
  });

  it("regra blocker ou documento: recusado, e os dois são passíveis de override", () => {
    const decision = decideFeedbackOutcome({
      conflicts: [warning, blocker, document],
      scopeChange: noScope,
      justification: "motivo",
    });
    expect(decision).toEqual({
      outcome: "rejected_conflict",
      reason: "blocking",
      blocking: [blocker, document],
      scopeVerdict: null,
    });
  });

  it("conflito vence a mudança de escopo, que fica guardada para o override", () => {
    const decision = decideFeedbackOutcome({
      conflicts: [blocker],
      scopeChange: scope,
      justification: null,
    });
    expect(decision).toMatchObject({
      outcome: "rejected_conflict",
      scopeVerdict: { affectedAcceptanceCriteria: ["AC-2"], explanation: "Remove o AC-2." },
    });
  });

  it("regra warning sem justificativa (ou só com espaços): recusado, sem override", () => {
    for (const justification of [null, undefined, "", "   "]) {
      expect(
        decideFeedbackOutcome({ conflicts: [warning], scopeChange: scope, justification }),
      ).toEqual({
        outcome: "rejected_conflict",
        reason: "warning_unjustified",
        blocking: [],
        scopeVerdict: null,
      });
    }
  });

  it("regra warning com justificativa segue: aceito, ou mudança de escopo", () => {
    expect(
      decideFeedbackOutcome({
        conflicts: [warning],
        scopeChange: noScope,
        justification: "streaming",
      }),
    ).toEqual({ outcome: "accepted" });
    expect(
      decideFeedbackOutcome({
        conflicts: [warning],
        scopeChange: scope,
        justification: "streaming",
      }),
    ).toEqual({
      outcome: "scope_change",
      scope: { affectedAcceptanceCriteria: ["AC-2"], explanation: "Remove o AC-2." },
    });
  });

  it("mudança de escopo sem critério apontado não conta", () => {
    expect(
      decideFeedbackOutcome({
        conflicts: [],
        scopeChange: { detected: true, affectedAcceptanceCriteria: [], explanation: "?" },
        justification: null,
      }),
    ).toEqual({ outcome: "accepted" });
  });

  it("regra info não entra", () => {
    expect(
      decideFeedbackOutcome({
        conflicts: [{ ...warning, severity: "info" }],
        scopeChange: noScope,
        justification: null,
      }),
    ).toEqual({ outcome: "accepted" });
  });
});

describe("canRequestOverride", () => {
  const base = {
    feedback: {
      outcome: "rejected_conflict" as const,
      authorUserId: "dev",
      checkpoint: "plan" as const,
      conflicts: [warning, blocker, document],
      createdAt: new Date("2026-12-14T12:00:00Z"),
    },
    requesterId: "dev",
    issueState: "spec_review" as const,
    existingRequests: 0,
    // A versão atual é anterior ao feedback.
    currentSpecVersionCreatedAt: new Date("2026-12-14T11:00:00Z") as Date | null,
  };

  it("um alvo por conflito bloqueante", () => {
    expect(canRequestOverride(base)).toEqual({ ok: true, targets: [blocker, document] });
  });

  it("recusas", () => {
    expect(
      canRequestOverride({ ...base, feedback: { ...base.feedback, outcome: "accepted" } }),
    ).toEqual({ ok: false, error: "not_rejected" });
    expect(canRequestOverride({ ...base, requesterId: "outro" })).toEqual({
      ok: false,
      error: "not_author",
    });
    expect(
      canRequestOverride({ ...base, feedback: { ...base.feedback, conflicts: [warning] } }),
    ).toEqual({ ok: false, error: "warning_only" });
    expect(canRequestOverride({ ...base, existingRequests: 1 })).toEqual({
      ok: false,
      error: "already_requested",
    });
    expect(canRequestOverride({ ...base, issueState: "spec_approved" })).toEqual({
      ok: false,
      error: "not_in_checkpoint",
    });
    expect(
      canRequestOverride({
        ...base,
        feedback: { ...base.feedback, checkpoint: "implementation" },
        issueState: "impl_review",
      }).ok,
    ).toBe(true);
  });

  it("versão da spec salva depois do feedback: ele perdeu a vez e não aceita pedido", () => {
    expect(
      canRequestOverride({
        ...base,
        currentSpecVersionCreatedAt: new Date("2026-12-14T12:00:01Z"),
      }),
    ).toEqual({ ok: false, error: "superseded" });
    expect(canRequestOverride({ ...base, currentSpecVersionCreatedAt: null }).ok).toBe(true);
    // Fora do checkpoint vem antes (P9).
    expect(
      canRequestOverride({
        ...base,
        issueState: "spec_approved",
        currentSpecVersionCreatedAt: new Date("2026-12-14T12:00:01Z"),
      }),
    ).toEqual({ ok: false, error: "not_in_checkpoint" });
  });
});

describe("decideOverride", () => {
  const base = {
    override: { status: "requested" as const, requestedBy: "dev" },
    deciderId: "lead",
    decision: "approved" as const,
    checkpoint: "plan" as const,
    issueState: "spec_review" as const,
    feedbackCreatedAt: new Date("2026-12-14T12:00:00Z"),
    currentSpecVersionCreatedAt: new Date("2026-12-14T11:00:00Z") as Date | null,
    siblings: [] as Array<{ id: string; status: "requested" | "approved" | "denied" }>,
  };

  it("aprovar o único pedido libera o feedback", () => {
    expect(decideOverride(base)).toEqual({
      ok: true,
      status: "approved",
      closeSiblingIds: [],
      feedbackReleased: true,
    });
  });

  it("com irmão pendente, o feedback ainda não é liberado; com todos aprovados, é", () => {
    expect(
      decideOverride({ ...base, siblings: [{ id: "o2", status: "requested" }] }),
    ).toMatchObject({ ok: true, feedbackReleased: false });
    expect(decideOverride({ ...base, siblings: [{ id: "o2", status: "approved" }] })).toMatchObject(
      { ok: true, feedbackReleased: true },
    );
  });

  it("negar fecha os irmãos pendentes e não libera", () => {
    expect(
      decideOverride({
        ...base,
        decision: "denied",
        siblings: [
          { id: "o2", status: "requested" },
          { id: "o3", status: "approved" },
        ],
      }),
    ).toEqual({ ok: true, status: "denied", closeSiblingIds: ["o2"], feedbackReleased: false });
  });

  it("recusas, nesta ordem: já decidido, quem pediu, fora do checkpoint", () => {
    expect(
      decideOverride({ ...base, override: { status: "approved", requestedBy: "lead" } }),
    ).toEqual({ ok: false, error: "already_decided" });
    expect(decideOverride({ ...base, deciderId: "dev" })).toEqual({
      ok: false,
      error: "requester",
    });
    expect(decideOverride({ ...base, deciderId: "dev", decision: "denied" })).toEqual({
      ok: false,
      error: "requester",
    });
    expect(decideOverride({ ...base, issueState: "spec_approved" })).toEqual({
      ok: false,
      error: "not_in_checkpoint",
    });
    // Negar continua possível com a tarefa fora do checkpoint (P9).
    expect(
      decideOverride({ ...base, decision: "denied", issueState: "spec_approved" }),
    ).toMatchObject({ ok: true, status: "denied" });
  });

  it("versão da spec salva depois do feedback: aprovar é recusado, negar continua possível", () => {
    const later = new Date("2026-12-14T12:00:01Z");
    expect(decideOverride({ ...base, currentSpecVersionCreatedAt: later })).toEqual({
      ok: false,
      error: "superseded",
    });
    expect(
      decideOverride({ ...base, decision: "denied", currentSpecVersionCreatedAt: later }),
    ).toMatchObject({ ok: true, status: "denied" });
    expect(decideOverride({ ...base, currentSpecVersionCreatedAt: null })).toMatchObject({
      ok: true,
      status: "approved",
    });
  });
});

describe("decideScopeChange", () => {
  const base = {
    status: "pending" as const,
    decision: "approved" as const,
    issueState: "needs_info" as const,
    dorResult: "passed" as const,
    returnState: "impl_review" as const,
  };

  it("aprovada com a DoR passando: a tarefa volta a ready, e o próximo /issue-pilot:spec aplica o feedback", () => {
    expect(decideScopeChange(base)).toEqual({ ok: true, status: "approved", to: "ready" });
    expect(decideScopeChange({ ...base, returnState: "spec_review" })).toEqual({
      ok: true,
      status: "approved",
      to: "ready",
    });
  });

  it("recusada com a DoR passando: a tarefa volta ao checkpoint de onde veio o feedback (2026-12-17)", () => {
    for (const returnState of ["spec_review", "impl_review"] as const) {
      expect(decideScopeChange({ ...base, decision: "rejected", returnState })).toEqual({
        ok: true,
        status: "rejected",
        to: returnState,
      });
    }
  });

  it("com a DoR falhando, a decisão vale e a tarefa fica em needs_info (P8)", () => {
    for (const decision of ["approved", "rejected"] as const) {
      for (const dorResult of ["missing_fields", "no_template", null] as const) {
        expect(decideScopeChange({ ...base, decision, dorResult })).toEqual({
          ok: true,
          status: decision,
          to: null,
        });
      }
    }
  });

  it("a tarefa que já saiu de needs_info não é movida", () => {
    for (const decision of ["approved", "rejected"] as const) {
      expect(decideScopeChange({ ...base, decision, issueState: "ready" })).toMatchObject({
        to: null,
      });
    }
  });

  it("só a pendente é decidida", () => {
    for (const status of ["approved", "rejected", "resolved_in_tracker"] as const) {
      expect(decideScopeChange({ ...base, status })).toEqual({
        ok: false,
        error: "already_decided",
      });
    }
  });
});

describe("feedback liberado e aplicação pendente", () => {
  it("origem do feedback liberado", () => {
    expect(feedbackRelease({ outcome: "accepted", scopeChangeStatus: null })).toBe("accepted");
    expect(feedbackRelease({ outcome: "overridden", scopeChangeStatus: null })).toBe("overridden");
    expect(feedbackRelease({ outcome: "scope_change", scopeChangeStatus: "approved" })).toBe(
      "scope_change_approved",
    );
    // Override aprovado de um feedback que também muda o escopo: espera o PO.
    expect(feedbackRelease({ outcome: "overridden", scopeChangeStatus: "pending" })).toBeNull();
    expect(feedbackRelease({ outcome: "overridden", scopeChangeStatus: "approved" })).toBe(
      "scope_change_approved",
    );
    for (const status of ["pending", "rejected", "resolved_in_tracker"] as const) {
      expect(feedbackRelease({ outcome: "scope_change", scopeChangeStatus: status })).toBeNull();
    }
    expect(feedbackRelease({ outcome: "rejected_conflict", scopeChangeStatus: null })).toBeNull();
  });

  const t0 = new Date("2026-12-14T10:00:00Z");
  const later = new Date("2026-12-14T11:00:00Z");
  const pending = {
    release: "accepted" as const,
    checkpoint: "plan" as const,
    resultingSpecVersion: null,
    createdAt: later,
    currentSpecVersionCreatedAt: t0,
    issueState: "spec_generating" as const,
  };

  it("pendente enquanto a tarefa está no checkpoint dele e nenhuma versão veio depois", () => {
    expect(isFeedbackPendingApplication(pending)).toBe(true);
    expect(isFeedbackPendingApplication({ ...pending, issueState: "spec_review" })).toBe(true);
    expect(
      isFeedbackPendingApplication({
        ...pending,
        checkpoint: "implementation",
        issueState: "impl_review",
      }),
    ).toBe(true);
    expect(
      isFeedbackPendingApplication({
        ...pending,
        release: "scope_change_approved",
        issueState: "ready",
      }),
    ).toBe(true);
  });

  it("deixa de estar pendente", () => {
    expect(isFeedbackPendingApplication({ ...pending, resultingSpecVersion: 2 })).toBe(false);
    expect(isFeedbackPendingApplication({ ...pending, release: null })).toBe(false);
    expect(isFeedbackPendingApplication({ ...pending, issueState: "spec_approved" })).toBe(false);
    // Uma versão salva depois do feedback, sem ele: perdeu a vez.
    expect(
      isFeedbackPendingApplication({
        ...pending,
        createdAt: t0,
        currentSpecVersionCreatedAt: later,
      }),
    ).toBe(false);
    // Feedback do CP2 não é aplicado com a tarefa em spec_generating; o do CP1, não em impl_review.
    expect(isFeedbackPendingApplication({ ...pending, checkpoint: "implementation" })).toBe(false);
    expect(isFeedbackPendingApplication({ ...pending, issueState: "impl_review" })).toBe(false);
    // Mudança aprovada vinda do CP2 também volta por ready → spec_generating.
    expect(
      isFeedbackPendingApplication({
        ...pending,
        release: "scope_change_approved",
        checkpoint: "implementation",
        issueState: "spec_generating",
      }),
    ).toBe(true);
    expect(
      isFeedbackPendingApplication({
        ...pending,
        release: "scope_change_approved",
        issueState: "needs_info",
      }),
    ).toBe(false);
  });
});

describe("planSpecSave", () => {
  it("sem feedback: só em spec_generating, voltando a spec_review pelo spec-writer", () => {
    expect(planSpecSave({ issueState: "spec_generating", feedback: null })).toEqual({
      ok: true,
      transition: { from: "spec_generating", to: "spec_review", actor: "spec-writer" },
    });
    expect(planSpecSave({ issueState: "impl_review", feedback: null })).toEqual({
      ok: false,
      error: "invalid_state",
    });
  });

  it("feedback do CP1 e mudança de escopo aprovada: em spec_generating", () => {
    for (const release of ["accepted", "overridden", "scope_change_approved"] as const) {
      expect(
        planSpecSave({
          issueState: "spec_generating",
          feedback: { pending: true, release, checkpoint: "plan" },
        }),
      ).toMatchObject({ ok: true, transition: { to: "spec_review" } });
    }
  });

  it("feedback do CP2: em impl_review, indo a implementing em nome do dev", () => {
    expect(
      planSpecSave({
        issueState: "impl_review",
        feedback: { pending: true, release: "accepted", checkpoint: "implementation" },
      }),
    ).toEqual({
      ok: true,
      transition: { from: "impl_review", to: "implementing", actor: "user" },
    });
  });

  it("recusas", () => {
    expect(
      planSpecSave({
        issueState: "spec_generating",
        feedback: { pending: false, release: "accepted", checkpoint: "plan" },
      }),
    ).toEqual({ ok: false, error: "feedback_not_applicable" });
    // Feedback do CP1 liberado com a tarefa ainda em spec_review: falta a transição do comando.
    expect(
      planSpecSave({
        issueState: "spec_review",
        feedback: { pending: true, release: "overridden", checkpoint: "plan" },
      }),
    ).toEqual({ ok: false, error: "invalid_state" });
    // Mudança de escopo aprovada nunca salva direto em impl_review.
    expect(
      planSpecSave({
        issueState: "impl_review",
        feedback: { pending: true, release: "scope_change_approved", checkpoint: "implementation" },
      }),
    ).toEqual({ ok: false, error: "invalid_state" });
  });
});

describe("feedback do revisor (feature 014)", () => {
  const rule = (severity: "blocker" | "warning" | "info") => ({
    source: "rule" as const,
    ruleVersionId: "018f4e7a-0000-7000-8000-000000000001",
    severity,
    explanation: "x",
  });
  const chunk = {
    source: "document" as const,
    documentId: "018f4e7a-0000-7000-8000-000000000002",
    documentVersionId: "018f4e7a-0000-7000-8000-000000000003",
    severity: "blocker" as const,
    explanation: "y",
  };
  const noScope = { detected: false, affectedAcceptanceCriteria: [], explanation: null };
  const scope = {
    detected: true,
    affectedAcceptanceCriteria: ["AC-2"],
    explanation: "Muda o AC-2.",
  };

  it("regra blocker ou trecho da base: recusado, sem override", () => {
    expect(decideReviewerFeedback({ conflicts: [rule("blocker")], scopeChange: scope })).toEqual({
      outcome: "rejected_conflict",
      blocking: [rule("blocker")],
    });
    expect(decideReviewerFeedback({ conflicts: [chunk], scopeChange: noScope })).toEqual({
      outcome: "rejected_conflict",
      blocking: [chunk],
    });
  });

  it("regra warning não barra o revisor (P3)", () => {
    expect(decideReviewerFeedback({ conflicts: [rule("warning")], scopeChange: noScope })).toEqual({
      outcome: "accepted",
    });
  });

  it("mudança de escopo: guardada no feedback, sem ScopeChange (P2)", () => {
    expect(
      decideReviewerFeedback({ conflicts: [rule("warning"), rule("info")], scopeChange: scope }),
    ).toEqual({
      outcome: "scope_change",
      scope: { affectedAcceptanceCriteria: ["AC-2"], explanation: "Muda o AC-2." },
    });
  });

  it("o texto: o corpo da revisão e cada comentário com arquivo:linha", () => {
    expect(
      reviewFeedbackBody({
        body: "  Trocar o cron por fila.\n",
        comments: [
          { path: "src/pix.ts", line: 12, body: "Pode disparar duas vezes." },
          { path: "src/fila.ts", line: null, body: "Falta o teste." },
          { path: null, line: null, body: "  " },
        ],
      }),
    ).toBe(
      "Trocar o cron por fila.\n\nsrc/pix.ts:12 Pode disparar duas vezes.\n\nsrc/fila.ts Falta o teste.",
    );
    expect(reviewFeedbackBody({ body: " ", comments: [] })).toBe("");
  });

  it("o texto é cortado no limite do feedback, com a marca", () => {
    const text = reviewFeedbackBody({ body: "x".repeat(20_000), comments: [] });
    expect(text).toHaveLength(REVIEW_FEEDBACK_LIMIT);
    expect(text.endsWith(REVIEW_FEEDBACK_CUT_MARK)).toBe(true);
  });

  it("aceito, fica pendente de aplicação em in_code_review (até o dev agir) e em implementing", () => {
    const pending = (issueState: IssueState, over: object = {}) =>
      isFeedbackPendingApplication({
        release: "accepted",
        checkpoint: "pull_request",
        resultingSpecVersion: null,
        createdAt: new Date("2026-12-18T12:00:00Z"),
        currentSpecVersionCreatedAt: new Date("2026-12-18T10:00:00Z"),
        issueState,
        ...over,
      });
    expect(pending("implementing")).toBe(true);
    expect(pending("in_code_review")).toBe(true);
    for (const state of ["quality_check", "impl_review", "pr_draft", "done"] as const) {
      expect(pending(state), state).toBe(false);
    }
    expect(pending("implementing", { resultingSpecVersion: 3 })).toBe(false);
    expect(pending("implementing", { release: null })).toBe(false);
    // Uma versão salva depois dele (o dev mandou outro feedback e o aplicou): perdeu a vez.
    expect(
      pending("implementing", { currentSpecVersionCreatedAt: new Date("2026-12-18T13:00:00Z") }),
    ).toBe(false);
  });

  it("o save_spec do delta do revisor: em implementing, sem transição (P1)", () => {
    const feedback = {
      pending: true,
      release: "accepted" as const,
      checkpoint: "pull_request" as const,
    };
    expect(planSpecSave({ issueState: "implementing", feedback })).toEqual({
      ok: true,
      transition: null,
    });
    expect(planSpecSave({ issueState: "impl_review", feedback })).toEqual({
      ok: false,
      error: "invalid_state",
    });
    // Em revisão o delta ainda não é salvo: primeiro o dev leva a tarefa a implementing.
    expect(planSpecSave({ issueState: "in_code_review", feedback })).toEqual({
      ok: false,
      error: "invalid_state",
    });
    expect(planSpecSave({ issueState: "implementing", feedback: null })).toEqual({
      ok: false,
      error: "invalid_state",
    });
    expect(
      planSpecSave({ issueState: "implementing", feedback: { ...feedback, pending: false } }),
    ).toEqual({ ok: false, error: "feedback_not_applicable" });
    // Feedback do dev não é aplicado em implementing.
    expect(
      planSpecSave({
        issueState: "implementing",
        feedback: { ...feedback, checkpoint: "implementation" },
      }),
    ).toEqual({ ok: false, error: "invalid_state" });
  });

  it("só o autor pede override: o feedback do revisor não tem autor", () => {
    expect(
      canRequestOverride({
        feedback: {
          outcome: "rejected_conflict",
          authorUserId: null,
          checkpoint: "plan",
          conflicts: [rule("blocker")],
          createdAt: new Date(),
        },
        requesterId: "018f4e7a-0000-7000-8000-000000000009",
        issueState: "spec_review",
        existingRequests: 0,
        currentSpecVersionCreatedAt: null,
      }),
    ).toEqual({ ok: false, error: "not_author" });
  });
});
