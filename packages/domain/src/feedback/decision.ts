// Decisões do feedback, do override e da mudança de escopo (feature 012; specs/features/012-feedback-conflito).
// Puro: sem I/O e sem fornecedor. Os services da API leem as linhas, chamam estas funções e gravam o resultado
// na mesma transação; a máquina de estados continua sendo a única que diz se uma transição existe.
import type { IssueState } from "../integrations/status-mapping.js";
import type { RuleSeverity } from "../rules/rule.js";
import type { DorResult } from "../workflow/intake.js";

/** Checkpoints em que o dev envia feedback (o `pull_request` é do revisor, feature 014). */
export type FeedbackCheckpoint = "plan" | "implementation";

export const FEEDBACK_CHECKPOINT_STATES: Readonly<Record<FeedbackCheckpoint, IssueState>> = {
  plan: "spec_review",
  implementation: "impl_review",
};

/** Checkpoint do estado em que o dev pode enviar feedback; nulo fora deles. */
export function feedbackCheckpointOf(state: IssueState): FeedbackCheckpoint | null {
  if (state === "spec_review") return "plan";
  if (state === "impl_review") return "implementation";
  return null;
}

export type FeedbackOutcome = "accepted" | "rejected_conflict" | "scope_change" | "overridden";
export type OverrideStatus = "requested" | "approved" | "denied";
export type ScopeChangeStatus = "pending" | "approved" | "rejected" | "resolved_in_tracker";

/** Conflito como fica gravado em `feedbacks.conflicts` (título e versão são lidos na consulta). */
export type FeedbackConflictRecord =
  | { source: "rule"; ruleVersionId: string; severity: RuleSeverity; explanation: string }
  | {
      source: "document";
      documentId: string;
      documentVersionId: string;
      /** Um trecho da base que o feedback contraria barra como regra `blocker` (spec 012, P7). */
      severity: "blocker";
      explanation: string;
    };

/** O que a validação viu de mudança de escopo, guardado em `feedbacks.scope_verdict`. */
export interface ScopeVerdict {
  affectedAcceptanceCriteria: string[];
  explanation: string;
}

export interface ScopeChangeFinding {
  detected: boolean;
  affectedAcceptanceCriteria: readonly string[];
  explanation: string | null;
}

export type FeedbackOutcomeDecision =
  | { outcome: "accepted" }
  | { outcome: "scope_change"; scope: ScopeVerdict }
  | {
      outcome: "rejected_conflict";
      /** `blocking`: regra blocker ou documento (aceita override); `warning_unjustified`: falta o `--justify`. */
      reason: "blocking" | "warning_unjustified";
      blocking: FeedbackConflictRecord[];
      /** Mudança de escopo vista junto com o conflito: vira `ScopeChange` se o override for aprovado. */
      scopeVerdict: ScopeVerdict | null;
    };

const scopeOf = (finding: ScopeChangeFinding): ScopeVerdict | null =>
  finding.detected && finding.affectedAcceptanceCriteria.length > 0
    ? {
        affectedAcceptanceCriteria: [...finding.affectedAcceptanceCriteria],
        explanation: finding.explanation ?? "",
      }
    : null;

/**
 * Resultado do feedback a partir do veredito do servidor. Precedência: conflito bloqueante, regra `warning`
 * sem justificativa, mudança de escopo, aceito. Regra `info` não entra.
 */
export function decideFeedbackOutcome(input: {
  conflicts: readonly FeedbackConflictRecord[];
  scopeChange: ScopeChangeFinding;
  justification?: string | null;
}): FeedbackOutcomeDecision {
  const blocking = input.conflicts.filter((conflict) => conflict.severity === "blocker");
  const scope = scopeOf(input.scopeChange);
  if (blocking.length > 0) {
    return { outcome: "rejected_conflict", reason: "blocking", blocking, scopeVerdict: scope };
  }
  const warned = input.conflicts.some((conflict) => conflict.severity === "warning");
  if (warned && !input.justification?.trim()) {
    return {
      outcome: "rejected_conflict",
      reason: "warning_unjustified",
      blocking: [],
      scopeVerdict: null,
    };
  }
  return scope ? { outcome: "scope_change", scope } : { outcome: "accepted" };
}

// ── Override ──

/**
 * Uma versão da spec foi salva depois do feedback: ele perdeu a vez e não pode mais virar versão (a mesma
 * conta de `isFeedbackPendingApplication`). Pedir ou aprovar override dele não teria efeito.
 */
export function isFeedbackSuperseded(input: {
  createdAt: Date;
  /** Data da versão atual da spec; nula se a tarefa não tem spec. */
  currentSpecVersionCreatedAt: Date | null;
}): boolean {
  return (
    input.currentSpecVersionCreatedAt !== null &&
    input.currentSpecVersionCreatedAt.getTime() > input.createdAt.getTime()
  );
}

export type OverrideRequestDecision =
  | { ok: true; targets: FeedbackConflictRecord[] }
  | {
      ok: false;
      error:
        | "not_rejected"
        | "not_author"
        | "warning_only"
        | "already_requested"
        | "not_in_checkpoint"
        | "superseded";
    };

/** Quem pode pedir override de um feedback, e de quais conflitos (um pedido por conflito bloqueante, P6). */
export function canRequestOverride(input: {
  feedback: {
    outcome: FeedbackOutcome;
    authorUserId: string | null;
    checkpoint: FeedbackCheckpoint;
    conflicts: readonly FeedbackConflictRecord[];
    createdAt: Date;
  };
  requesterId: string;
  issueState: IssueState;
  existingRequests: number;
  /** Data da versão atual da spec; nula se a tarefa não tem spec. */
  currentSpecVersionCreatedAt: Date | null;
}): OverrideRequestDecision {
  const { feedback } = input;
  if (feedback.outcome !== "rejected_conflict") return { ok: false, error: "not_rejected" };
  if (feedback.authorUserId !== input.requesterId) return { ok: false, error: "not_author" };
  const targets = feedback.conflicts.filter((conflict) => conflict.severity === "blocker");
  if (targets.length === 0) return { ok: false, error: "warning_only" };
  if (input.existingRequests > 0) return { ok: false, error: "already_requested" };
  if (input.issueState !== FEEDBACK_CHECKPOINT_STATES[feedback.checkpoint]) {
    return { ok: false, error: "not_in_checkpoint" };
  }
  if (
    isFeedbackSuperseded({
      createdAt: feedback.createdAt,
      currentSpecVersionCreatedAt: input.currentSpecVersionCreatedAt,
    })
  ) {
    return { ok: false, error: "superseded" };
  }
  return { ok: true, targets };
}

export type OverrideDecision =
  | {
      ok: true;
      status: "approved" | "denied";
      /** Outros pedidos pendentes do mesmo feedback, fechados como negados quando este é negado. */
      closeSiblingIds: string[];
      /** Todos os pedidos do feedback aprovados: ele vira `overridden`. */
      feedbackReleased: boolean;
    }
  | { ok: false; error: "already_decided" | "requester" | "not_in_checkpoint" | "superseded" };

export function decideOverride(input: {
  override: { status: OverrideStatus; requestedBy: string };
  deciderId: string;
  decision: "approved" | "denied";
  checkpoint: FeedbackCheckpoint;
  issueState: IssueState;
  feedbackCreatedAt: Date;
  /** Data da versão atual da spec; nula se a tarefa não tem spec. */
  currentSpecVersionCreatedAt: Date | null;
  /** Os outros pedidos do mesmo feedback. */
  siblings: ReadonlyArray<{ id: string; status: OverrideStatus }>;
}): OverrideDecision {
  if (input.override.status !== "requested") return { ok: false, error: "already_decided" };
  if (input.override.requestedBy === input.deciderId) return { ok: false, error: "requester" };
  if (input.decision === "denied") {
    return {
      ok: true,
      status: "denied",
      closeSiblingIds: input.siblings.filter((s) => s.status === "requested").map((s) => s.id),
      feedbackReleased: false,
    };
  }
  // Aprovar só com a tarefa ainda no checkpoint do feedback (P9); negar continua possível.
  if (input.issueState !== FEEDBACK_CHECKPOINT_STATES[input.checkpoint]) {
    return { ok: false, error: "not_in_checkpoint" };
  }
  // Nem com uma versão da spec salva depois do feedback: aprovado, ele não poderia mais ser aplicado.
  if (
    isFeedbackSuperseded({
      createdAt: input.feedbackCreatedAt,
      currentSpecVersionCreatedAt: input.currentSpecVersionCreatedAt,
    })
  ) {
    return { ok: false, error: "superseded" };
  }
  return {
    ok: true,
    status: "approved",
    closeSiblingIds: [],
    feedbackReleased: input.siblings.every((sibling) => sibling.status === "approved"),
  };
}

// ── Mudança de escopo ──

export type ScopeChangeDecision =
  | {
      ok: true;
      status: "approved" | "rejected";
      /**
       * Para onde a tarefa vai: `ready` na aprovação (o próximo `/issue-pilot:spec` aplica o feedback) ou, na
       * recusa, o checkpoint de onde veio o feedback (2026-12-17). Nulo se a tarefa já saiu de `needs_info` ou
       * a DoR não passa (P8).
       */
      to: IssueState | null;
    }
  | { ok: false; error: "already_decided" };

export function decideScopeChange(input: {
  status: ScopeChangeStatus;
  decision: "approved" | "rejected";
  issueState: IssueState;
  dorResult: DorResult | null;
  /** O checkpoint de onde a tarefa saiu (`scope_changes.return_state`). */
  returnState: IssueState;
}): ScopeChangeDecision {
  if (input.status !== "pending") return { ok: false, error: "already_decided" };
  const moves = input.issueState === "needs_info" && input.dorResult === "passed";
  return {
    ok: true,
    status: input.decision,
    to: moves ? (input.decision === "approved" ? "ready" : input.returnState) : null,
  };
}

// ── Aplicação (ADR-0015) ──

/** De onde vem a liberação de um feedback para virar versão. */
export type FeedbackRelease = "accepted" | "overridden" | "scope_change_approved";

/**
 * Feedback liberado: aceito, com todos os overrides aprovados, ou com a mudança de escopo aprovada. Um
 * feedback com override que também muda o escopo espera a decisão do PO.
 */
export function feedbackRelease(input: {
  outcome: FeedbackOutcome;
  scopeChangeStatus: ScopeChangeStatus | null;
}): FeedbackRelease | null {
  if (input.scopeChangeStatus) {
    return input.scopeChangeStatus === "approved" ? "scope_change_approved" : null;
  }
  if (input.outcome === "accepted" || input.outcome === "overridden") return input.outcome;
  return null;
}

/** Estados em que um feedback liberado ainda pode virar versão. */
const APPLICABLE_STATES: Readonly<Record<FeedbackCheckpoint, readonly IssueState[]>> = {
  plan: ["spec_review", "spec_generating"],
  implementation: ["impl_review"],
};
/** A mudança de escopo aprovada volta por `ready` e é aplicada pelo próximo `/issue-pilot:spec`. */
const SCOPE_APPLICABLE_STATES: readonly IssueState[] = ["ready", "spec_generating"];

/**
 * O feedback liberado ainda espera a versão que o aplica: sem versão, com a tarefa num estado em que ele pode
 * ser aplicado, e sem nenhuma versão de spec salva depois dele (uma versão mais nova sem ele = perdeu a vez).
 */
export function isFeedbackPendingApplication(input: {
  release: FeedbackRelease | null;
  checkpoint: FeedbackCheckpoint;
  resultingSpecVersion: number | null;
  createdAt: Date;
  /** Data da versão atual da spec; nula se a tarefa não tem spec. */
  currentSpecVersionCreatedAt: Date | null;
  issueState: IssueState;
}): boolean {
  if (!input.release || input.resultingSpecVersion !== null) return false;
  if (isFeedbackSuperseded(input)) return false;
  const states =
    input.release === "scope_change_approved"
      ? SCOPE_APPLICABLE_STATES
      : APPLICABLE_STATES[input.checkpoint];
  return states.includes(input.issueState);
}

export type SpecSavePlan =
  | {
      ok: true;
      transition:
        | { from: "spec_generating"; to: "spec_review"; actor: "spec-writer" }
        | { from: "impl_review"; to: "implementing"; actor: "user" };
    }
  | { ok: false; error: "invalid_state" | "feedback_not_applicable" };

/**
 * O que o `save_spec` aceita. Sem feedback, só em `spec_generating` (feature 011). Com feedback, ele precisa
 * estar pendente de aplicação; o do checkpoint 2 é salvo com a tarefa em `impl_review`, que vai a
 * `implementing` na mesma transação (spec 012, P4).
 */
export function planSpecSave(input: {
  issueState: IssueState;
  feedback: {
    pending: boolean;
    release: FeedbackRelease | null;
    checkpoint: FeedbackCheckpoint;
  } | null;
}): SpecSavePlan {
  const { feedback } = input;
  if (feedback && !feedback.pending) return { ok: false, error: "feedback_not_applicable" };
  if (input.issueState === "spec_generating") {
    return {
      ok: true,
      transition: { from: "spec_generating", to: "spec_review", actor: "spec-writer" },
    };
  }
  if (
    input.issueState === "impl_review" &&
    feedback?.checkpoint === "implementation" &&
    feedback.release !== "scope_change_approved"
  ) {
    return { ok: true, transition: { from: "impl_review", to: "implementing", actor: "user" } };
  }
  return { ok: false, error: "invalid_state" };
}
