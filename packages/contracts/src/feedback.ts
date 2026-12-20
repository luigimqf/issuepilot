// Feedback, override e mudança de escopo (feature 012). Espelha contracts/openapi.yaml (schemas Feedback,
// FeedbackInput, Override, ScopeChange, PendingFeedback e os corpos das decisões). Não depende de `issues.ts`
// (que importa daqui o schema do histórico).
import { z } from "zod";
import { userSchema } from "./identity.js";
import { PR_MESSAGES } from "./pull-requests.js";
import { CHECKPOINTS, ruleConflictSchema, conflictDocumentSchema } from "./specs.js";

export const FEEDBACK_LIMITS = {
  body: 10_000,
  warningJustification: 5000,
  overrideJustificationMin: 10,
  overrideJustification: 5000,
  note: 5000,
  /** Máximo de itens nas listas da tela Aprovações pendentes. */
  list: 200,
} as const;

export const FEEDBACK_SOURCES = ["developer", "reviewer"] as const;
export const FEEDBACK_OUTCOMES = ["accepted", "rejected_conflict", "scope_change", "overridden"] as const;
export const feedbackOutcomeSchema = z.enum(FEEDBACK_OUTCOMES);
export type FeedbackOutcome = z.infer<typeof feedbackOutcomeSchema>;

export const OVERRIDE_STATUSES = ["requested", "approved", "denied"] as const;
export const overrideStatusSchema = z.enum(OVERRIDE_STATUSES);
export type OverrideStatus = z.infer<typeof overrideStatusSchema>;

export const SCOPE_CHANGE_STATUSES = ["pending", "approved", "rejected", "resolved_in_tracker"] as const;
export const scopeChangeStatusSchema = z.enum(SCOPE_CHANGE_STATUSES);
export type ScopeChangeStatus = z.infer<typeof scopeChangeStatusSchema>;

/** De onde vem um feedback liberado que ainda não virou versão. */
export const PENDING_FEEDBACK_ORIGINS = ["accepted", "overridden", "scope_change_approved"] as const;

const checkpointSchema = z.enum(CHECKPOINTS);

type ConflictTarget =
  | { source: "rule"; ruleTitle: string | null; ruleVersion: number | null }
  | { source: "document"; document: { title: string; version: number } | null };

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** `a regra "X" (v3)` ou `o documento "X · versão 2"`. */
const targetText = (target: ConflictTarget): string =>
  target.source === "document"
    ? `o documento "${target.document?.title ?? ""} · versão ${target.document?.version ?? ""}"`
    : `a regra "${target.ruleTitle ?? ""}" (v${target.ruleVersion ?? ""})`;

const withoutFinalPeriod = (text: string) => text.trim().replace(/\.+$/, "");

const REJECTED_CLOSING = "Você pode reformular ou pedir override.";

/** Textos da spec 012 (tabela "Textos da interface"). */
export const FEEDBACK_MESSAGES = {
  accepted: (version: number, added: number, invalidated: number) =>
    `Feedback aceito. Spec v${version} gerada: ${plural(added, "tarefa nova", "tarefas novas")}, ${plural(invalidated, "invalidada", "invalidadas")}.`,
  rejectedLine: (conflict: ConflictTarget & { explanation: string }) =>
    `Feedback recusado: conflita com ${targetText(conflict)}. ${conflict.explanation}`,
  rejectedClosing: REJECTED_CLOSING,
  /** Uma linha por conflito e o fecho uma vez (com um conflito só, é o texto da tabela). */
  rejected: (conflicts: ReadonlyArray<ConflictTarget & { explanation: string }>) => {
    const lines = conflicts.map((conflict) => FEEDBACK_MESSAGES.rejectedLine(conflict));
    return lines.length === 1
      ? `${lines[0]} ${REJECTED_CLOSING}`
      : [...lines, REJECTED_CLOSING].join("\n");
  },
  warningNeedsJustification:
    'Este feedback conflita com uma regra de aviso. Reenvie com --justify "<motivo>".',
  overrideRequested: "Pedido de override enviado. Um Tech Lead ou Admin precisa aprovar.",
  /** Depois do `save_spec` que aplica um feedback com override. */
  overrideApplied: (approver: string, version: number) =>
    `Override aprovado por ${approver}. O feedback foi aplicado na spec v${version}.`,
  overrideDenied: (approver: string, note: string | null) =>
    note ? `Override negado por ${approver}: ${note}` : `Override negado por ${approver}.`,
  requesterCannotDecide: "Quem pediu o override não pode aprová-lo.",
  scopeChange: (acs: readonly string[]) =>
    `Este feedback muda o escopo (${acs.join(", ")}). A tarefa voltou ao PO para validação.`,
  wrongState: "Feedback só pode ser enviado nos estados spec_review ou impl_review.",
  empty: "Escreva o feedback entre aspas.",
  notInCheckpoint: "A tarefa não está mais no checkpoint deste feedback.",
  /** 409 do pedido e da aprovação de override de um feedback que perdeu a vez. */
  overrideSuperseded:
    "Este feedback não pode mais ser aplicado: uma versão da spec foi salva depois dele.",
  /** 409 do envio: a tarefa já tem um feedback liberado esperando a versão que o aplica (spec 012, P10). */
  pendingApplication: (key: string) =>
    `Há um feedback liberado e ainda não aplicado em ${key}. Rode /issue-pilot:feedback --id ${key} --apply antes de enviar outro.`,
  nothingToApply: (key: string) => `Não há feedback a aplicar em ${key}.`,
  overrideAlreadyRequested: "Este feedback já tem um pedido de override.",
  nothingToOverride: (key: string) =>
    `Não há feedback recusado por conflito em ${key} para pedir override.`,
  noSpec: (key: string) =>
    `A tarefa ${key} ainda não tem spec. Rode /issue-pilot:spec --id ${key}.`,
  /** 503 do envio: fila fora, Claude API indisponível ou prazo estourado (nada é gravado). */
  conflictCheckUnavailable:
    "Não foi possível validar o feedback contra as regras agora. Tente de novo em instantes.",
  /** 409 do pedido de override de um feedback que não foi recusado por conflito. */
  notOverridable: "Só um feedback recusado por conflito aceita pedido de override.",
  /** 409 do `save_spec` com um `feedbackId` que não está pendente de aplicação nesta tarefa (ADR-0015). */
  notApplicable:
    "Este feedback não pode ser aplicado: ele não está liberado, já virou versão ou a tarefa seguiu adiante.",
  /** Pré-checagem de um texto de feedback (`check_rule_conflict`), sem registrar nada. */
  checkNoConflict: "Nenhum conflito com as regras, a base de conhecimento e os critérios de aceite.",
  checkWarningLine: (title: string, version: number, explanation: string) =>
    `Este texto conflita com a regra de aviso "${title}" (v${version}): ${explanation}`,
  checkScopeLine: (acs: readonly string[], explanation: string) =>
    `Este texto muda o escopo (${acs.join(", ")}): ${explanation}`,
  overrideAlreadyDecided: "Este pedido já foi decidido.",
  scopeChangeAlreadyDecided: "Esta mudança de escopo já foi decidida.",
  statusOverridePending: "Pedido de override aguardando aprovação de um Tech Lead ou Admin.",
  statusOverrideApproved: (approver: string, key: string) =>
    `Override aprovado por ${approver}. Rode /issue-pilot:feedback --id ${key} --apply para aplicar o feedback.`,
  /** Feedback aceito cuja versão ainda não foi salva (o agente parou no meio, por exemplo). */
  statusAcceptedPending: (key: string) =>
    `Feedback aceito e ainda não aplicado. Rode /issue-pilot:feedback --id ${key} --apply para aplicar o feedback.`,
  /** Nota de quem aprovou um override ou uma mudança de escopo, numa linha própria depois do aviso. */
  statusDecisionNote: (approver: string, note: string) => `Nota de ${approver}: ${note}`,
  statusScopePending: "Mudança de escopo aguardando a validação do PO.",
  statusScopeApproved: (approver: string, key: string) =>
    `Mudança de escopo aprovada por ${approver}. Rode /issue-pilot:spec --id ${key} para aplicar o feedback.`,
  statusScopeRejected: (approver: string, note: string | null) =>
    note
      ? `Mudança de escopo recusada por ${approver}: ${note}`
      : `Mudança de escopo recusada por ${approver}.`,
  /** Corpo do comentário do feedback aceito: o autor vai no texto (o Jira publica com a conta da integração). */
  commentFeedback: (input: {
    author: string;
    checkpoint: number;
    body: string;
    justification?: string | null;
  }) =>
    [
      `Feedback de ${input.author} (checkpoint ${input.checkpoint}): ${input.body}`,
      ...(input.justification ? [`Justificativa: ${input.justification}`] : []),
    ].join("\n"),
  commentOverrideRequested: (requester: string, target: ConflictTarget) =>
    `Override pedido por ${requester} para ${targetText(target)}. Aguardando aprovação de um Tech Lead ou Admin.`,
  commentOverrideApproved: (approver: string, target: ConflictTarget, justification: string) =>
    `Override aprovado por ${approver} para ${targetText(target)}. Justificativa: ${justification}`,
  commentOverrideDenied: (approver: string, target: ConflictTarget) =>
    `Override negado por ${approver} para ${targetText(target)}.`,
  commentScopeChange: (input: { body: string; acs: readonly string[]; explanation: string }) =>
    `O feedback "${input.body}" muda o escopo (${input.acs.join(", ")}): ${withoutFinalPeriod(input.explanation)}. PO, valide no Issue-Pilot ou ajuste a tarefa.`,
  showNone: "Feedback: nenhum.",
  showHistory: (count: number) => `Feedback: ${count} no histórico.`,
  showLine: (line: { date: string; outcome: string; body: string }) =>
    `${line.date} [${line.outcome}] ${line.body}`,
} as const;

// ── Envio (POST /issues/{issueKey}/feedback) ──

export const feedbackInputSchema = z.object({
  repositoryId: z.uuid(),
  body: z
    .string()
    .min(1, FEEDBACK_MESSAGES.empty)
    .max(FEEDBACK_LIMITS.body)
    .refine((value) => value.trim().length > 0, FEEDBACK_MESSAGES.empty),
  warningJustification: z.string().max(FEEDBACK_LIMITS.warningJustification).nullable().optional(),
});
export type FeedbackInput = z.infer<typeof feedbackInputSchema>;

// ── Override ──

export const overrideSchema = z.object({
  id: z.uuid(),
  feedbackId: z.uuid(),
  feedbackBody: z.string(),
  issueKey: z.string(),
  projectId: z.uuid(),
  checkpoint: checkpointSchema,
  ruleVersionId: z.uuid().nullable(),
  ruleTitle: z.string().nullable(),
  ruleVersion: z.int().nullable(),
  document: conflictDocumentSchema.nullable(),
  explanation: z.string(),
  requestedBy: userSchema,
  justification: z.string(),
  status: overrideStatusSchema,
  decidedBy: userSchema.nullable(),
  decidedAt: z.iso.datetime().nullable(),
  note: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type Override = z.infer<typeof overrideSchema>;

export const overrideListSchema = z.object({ data: z.array(overrideSchema) });
export type OverrideList = z.infer<typeof overrideListSchema>;

export const overrideListQuerySchema = z.object({ status: overrideStatusSchema.optional() });

export const overrideRequestInputSchema = z.object({
  justification: z
    .string()
    .min(FEEDBACK_LIMITS.overrideJustificationMin)
    .max(FEEDBACK_LIMITS.overrideJustification),
});
export type OverrideRequestInput = z.infer<typeof overrideRequestInputSchema>;

export const overrideDecisionInputSchema = z.object({
  decision: z.enum(["approved", "denied"]),
  note: z.string().max(FEEDBACK_LIMITS.note).optional(),
});
export type OverrideDecisionInput = z.infer<typeof overrideDecisionInputSchema>;

// ── Mudança de escopo ──

export const scopeChangeSchema = z.object({
  id: z.uuid(),
  issueKey: z.string(),
  projectId: z.uuid(),
  feedbackId: z.uuid(),
  feedbackBody: z.string(),
  checkpoint: checkpointSchema,
  affectedAcceptanceCriteria: z.array(z.string()),
  explanation: z.string(),
  status: scopeChangeStatusSchema,
  decidedBy: userSchema.nullable(),
  decidedAt: z.iso.datetime().nullable(),
  note: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type ScopeChange = z.infer<typeof scopeChangeSchema>;

export const scopeChangeListSchema = z.object({ data: z.array(scopeChangeSchema) });
export type ScopeChangeList = z.infer<typeof scopeChangeListSchema>;

export const scopeChangeListQuerySchema = z.object({ status: scopeChangeStatusSchema.optional() });

export const scopeChangeDecisionInputSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  note: z.string().max(FEEDBACK_LIMITS.note).optional(),
});
export type ScopeChangeDecisionInput = z.infer<typeof scopeChangeDecisionInputSchema>;

// ── Feedback ──

export const feedbackSchema = z.object({
  id: z.uuid(),
  checkpoint: checkpointSchema,
  source: z.enum(FEEDBACK_SOURCES),
  author: userSchema.nullable(),
  reviewerLogin: z.string().nullable().optional(),
  /** Origem `reviewer` (feature 014): link da revisão no GitHub. */
  reviewUrl: z.url().nullable().optional(),
  body: z.string(),
  outcome: feedbackOutcomeSchema,
  conflicts: z.array(ruleConflictSchema),
  warningJustification: z.string().nullable(),
  scopeChange: scopeChangeSchema.nullable(),
  /** Pedido do revisor que muda o escopo (feature 014, P2): os critérios afetados; não há `scopeChange`. */
  affectedAcceptanceCriteria: z.array(z.string()).optional(),
  overrides: z.array(overrideSchema),
  resultingSpecVersion: z.int().nullable(),
  pendingApplication: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type Feedback = z.infer<typeof feedbackSchema>;

export const feedbackListSchema = z.object({ data: z.array(feedbackSchema) });
export type FeedbackList = z.infer<typeof feedbackListSchema>;

/** Feedback liberado e ainda sem versão, como o contexto da tarefa o entrega ao `spec-writer`. */
export const pendingFeedbackSchema = z.object({
  id: z.uuid(),
  checkpoint: checkpointSchema,
  source: z.enum(FEEDBACK_SOURCES),
  /** Origem `reviewer`: o texto é de alguém de fora do tenant. */
  reviewerLogin: z.string().nullable(),
  body: z.string(),
  origin: z.enum(PENDING_FEEDBACK_ORIGINS),
  warningJustification: z.string().nullable(),
  overriddenRules: z.array(
    z.object({ ruleVersionId: z.uuid(), ruleTitle: z.string(), ruleVersion: z.int() }),
  ),
  createdAt: z.iso.datetime(),
});
export type PendingFeedback = z.infer<typeof pendingFeedbackSchema>;

/** Estado da tarefa em cada checkpoint em que o dev envia feedback. */
const CHECKPOINT_STATES: Record<string, string> = { plan: "spec_review", implementation: "impl_review" };

/** Estados em que o pedido do revisor ainda espera uma resposta do dev (da volta a `implementing` até o CP3). */
const REVIEWER_NOTICE_STATES = ["implementing", "quality_check", "impl_review", "pr_draft", "escalated"];

/**
 * Em `in_code_review` a tarefa espera o dev agir (2026-12-19): o aceito aparece enquanto espera o delta; o
 * recusado e o de mudança de escopo, enquanto o PR está em `changes_requested` (de volta à revisão depois das
 * correções, o PR já saiu desse estado).
 */
function reviewerNoticeApplies(state: string, pullRequestState: string | null, latest: Feedback) {
  if (REVIEWER_NOTICE_STATES.includes(state)) return true;
  if (state !== "in_code_review") return false;
  return latest.outcome === "accepted" || pullRequestState === "changes_requested";
}

/**
 * Avisos do pedido do revisor (feature 014): recusado por regra ou documento, mudança de escopo (P2, P3) e o
 * aceito que ainda espera o delta (P1). Sem override nem decisão do PO: o dev responde ao revisor no PR.
 */
function reviewerNotices(
  key: string,
  state: string,
  pullRequestState: string | null,
  latest: Feedback,
): string[] {
  if (!reviewerNoticeApplies(state, pullRequestState, latest)) return [];
  const login = latest.reviewerLogin ?? "";
  if (latest.outcome === "accepted") {
    return latest.pendingApplication ? [PR_MESSAGES.reviewerDeltaPending(login, key)] : [];
  }
  if (latest.outcome === "scope_change") {
    return [PR_MESSAGES.reviewerScopeChange(login, latest.affectedAcceptanceCriteria ?? [])];
  }
  if (latest.outcome !== "rejected_conflict") return [];
  return latest.conflicts
    .filter((conflict) => conflict.severity === "blocker")
    .map((conflict) =>
      conflict.source === "document"
        ? PR_MESSAGES.reviewerDocumentConflict(
            login,
            conflict.document?.title ?? "",
            conflict.document?.version ?? 0,
          )
        : PR_MESSAGES.reviewerRuleConflict(login, conflict.ruleTitle ?? "", conflict.ruleVersion ?? 0),
    );
}

/**
 * Avisos do `/issue-pilot:status` (`IssueStatus.notices`) a partir do feedback mais recente da tarefa: o que o
 * dev espera (override ou validação do PO), o que foi decidido (com a nota de quem decidiu) e o comando que
 * aplica o que foi liberado.
 */
export function feedbackStatusNotices(input: {
  key: string;
  /** Estado atual da tarefa. */
  state: string;
  /** O feedback mais recente; sem feedback, não há aviso. */
  latest: Feedback | null;
  /** Estado do PR da tarefa, se houver: decide os avisos do pedido do revisor em `in_code_review`. */
  pullRequestState?: string | null;
}): string[] {
  const { latest, key, state } = input;
  if (!latest) return [];
  if (latest.source === "reviewer") {
    return reviewerNotices(key, state, input.pullRequestState ?? null, latest);
  }
  const scope = latest.scopeChange;
  if (scope) {
    if (scope.status === "pending") return [FEEDBACK_MESSAGES.statusScopePending];
    const decider = scope.decidedBy?.name ?? "";
    if (scope.status === "approved" && latest.pendingApplication) {
      return [
        FEEDBACK_MESSAGES.statusScopeApproved(decider, key),
        ...(scope.note ? [FEEDBACK_MESSAGES.statusDecisionNote(decider, scope.note)] : []),
      ];
    }
    // A recusa aparece enquanto a tarefa espera o próximo passo do dev: de volta ao checkpoint de onde veio o
    // feedback (desde 2026-12-17), ou em `needs_info`/`ready` quando a DoR segurou a tarefa.
    if (
      scope.status === "rejected" &&
      (state === CHECKPOINT_STATES[latest.checkpoint] || state === "ready" || state === "needs_info")
    ) {
      return [FEEDBACK_MESSAGES.statusScopeRejected(decider, scope.note)];
    }
    return [];
  }
  const { overrides } = latest;
  if (overrides.length === 0) {
    // Aceito e ainda sem versão: o dev retoma com o `--apply`.
    return latest.outcome === "accepted" && latest.pendingApplication
      ? [FEEDBACK_MESSAGES.statusAcceptedPending(key)]
      : [];
  }
  if (latest.outcome === "overridden") {
    if (!latest.pendingApplication) return [];
    const approver = overrides.findLast((item) => item.decidedBy)?.decidedBy?.name ?? "";
    const notes = overrides.flatMap((item) =>
      item.status === "approved" && item.decidedBy && item.note
        ? [FEEDBACK_MESSAGES.statusDecisionNote(item.decidedBy.name, item.note)]
        : [],
    );
    return [FEEDBACK_MESSAGES.statusOverrideApproved(approver, key), ...new Set(notes)];
  }
  // Negado por uma pessoa (os pedidos irmãos fechados pelo sistema não têm decisor).
  const denied = overrides.find((item) => item.status === "denied" && item.decidedBy);
  if (denied) {
    return state === CHECKPOINT_STATES[latest.checkpoint]
      ? [FEEDBACK_MESSAGES.overrideDenied(denied.decidedBy!.name, denied.note)]
      : [];
  }
  return overrides.some((item) => item.status === "requested")
    ? [FEEDBACK_MESSAGES.statusOverridePending]
    : [];
}
