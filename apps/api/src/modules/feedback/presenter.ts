// Como feedback, override e mudança de escopo saem pela API (feature 012), e quais feedbacks liberados ainda
// esperam a versão que os aplica (ADR-0015). Funções sobre a transação do tenant, usadas pelos módulos
// `feedback`, `specs` (contexto e `save_spec`) e `workflow` (detalhe e status da tarefa).
import type {
  ConflictDocument,
  Feedback,
  Override,
  RuleConflict,
  ScopeChange,
  User,
} from "@issue-pilot/contracts";
import {
  feedbacksRepo,
  identityRepo,
  overridesRepo,
  scopeChangesRepo,
  specsRepo,
  type ConflictTargets,
  type FeedbackConflictJson,
  type FeedbackRow,
  type IssueRow,
  type OverrideRow,
  type OverrideView,
  type ScopeChangeRow,
  type ScopeChangeView,
  type Tx,
} from "@issue-pilot/db";
import {
  feedbackRelease,
  isFeedbackPendingApplication,
  type FeedbackRelease,
} from "@issue-pilot/domain";
import { toUser } from "../identity/mappers.js";

/** Ator dos efeitos que o servidor aplica sozinho (ida a `needs_info`, fechamento de pedidos irmãos). */
export const FEEDBACK_SYSTEM_ACTOR = { actorType: "system", actorId: "api:feedback" } as const;

type Users = Map<string, User>;

async function usersOf(tx: Tx, ids: ReadonlyArray<string | null>): Promise<Users> {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map();
  const rows = await identityRepo.listUsersByIds(tx, unique);
  return new Map(rows.map((row) => [row.id, toUser(row)]));
}

const documentOf = (
  targets: ConflictTargets,
  documentVersionId: string,
): ConflictDocument | null => {
  const target = targets.documents.get(documentVersionId);
  return target ? { documentVersionId, ...target } : null;
};

function toConflict(conflict: FeedbackConflictJson, targets: ConflictTargets): RuleConflict {
  if (conflict.source === "document") {
    return {
      source: "document",
      ruleVersionId: null,
      ruleTitle: null,
      ruleVersion: null,
      document: documentOf(targets, conflict.documentVersionId),
      severity: "blocker",
      explanation: conflict.explanation,
    };
  }
  const rule = targets.rules.get(conflict.ruleVersionId);
  return {
    source: "rule",
    ruleVersionId: conflict.ruleVersionId,
    ruleTitle: rule?.title ?? null,
    ruleVersion: rule?.version ?? null,
    document: null,
    severity: conflict.severity,
    explanation: conflict.explanation,
  };
}

const targetIds = (rows: readonly FeedbackRow[], overrides: readonly OverrideRow[]) => ({
  ruleVersionIds: [
    ...rows.flatMap((row) =>
      row.conflicts.flatMap((c) => (c.source === "rule" ? [c.ruleVersionId] : [])),
    ),
    ...overrides.flatMap((row) => (row.ruleVersionId ? [row.ruleVersionId] : [])),
  ],
  documentVersionIds: [
    ...rows.flatMap((row) =>
      row.conflicts.flatMap((c) => (c.source === "document" ? [c.documentVersionId] : [])),
    ),
    ...overrides.flatMap((row) => (row.documentVersionId ? [row.documentVersionId] : [])),
  ],
});

function toOverride(
  row: OverrideRow,
  feedback: FeedbackRow,
  issue: IssueRow,
  users: Users,
  targets: ConflictTargets,
): Override {
  const rule = row.ruleVersionId ? targets.rules.get(row.ruleVersionId) : undefined;
  return {
    id: row.id,
    feedbackId: row.feedbackId,
    feedbackBody: feedback.body,
    issueKey: issue.externalKey,
    projectId: issue.projectId,
    checkpoint: feedback.checkpoint,
    ruleVersionId: row.ruleVersionId,
    ruleTitle: rule?.title ?? null,
    ruleVersion: rule?.version ?? null,
    document: row.documentVersionId ? documentOf(targets, row.documentVersionId) : null,
    explanation: row.explanation,
    requestedBy: users.get(row.requestedBy)!,
    justification: row.justification,
    status: row.status,
    decidedBy: row.decidedBy ? (users.get(row.decidedBy) ?? null) : null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    note: row.decisionNote,
    createdAt: row.createdAt.toISOString(),
  };
}

function toScopeChange(
  row: ScopeChangeRow,
  feedback: FeedbackRow,
  issue: IssueRow,
  users: Users,
): ScopeChange {
  return {
    id: row.id,
    issueKey: issue.externalKey,
    projectId: issue.projectId,
    feedbackId: row.feedbackId,
    feedbackBody: feedback.body,
    checkpoint: feedback.checkpoint,
    affectedAcceptanceCriteria: row.affectedAcceptanceCriteria,
    explanation: row.explanation,
    status: row.status,
    decidedBy: row.decidedBy ? (users.get(row.decidedBy) ?? null) : null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    note: row.decisionNote,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface FeedbackApplication {
  feedback: FeedbackRow;
  /** De onde vem a liberação; nulo se o feedback não está liberado. */
  release: FeedbackRelease | null;
  /** Liberado, sem versão e ainda aplicável no estado atual da tarefa. */
  pending: boolean;
}

/** Situação de aplicação de cada feedback da tarefa (ADR-0015), na ordem recebida. */
export async function feedbackApplications(
  tx: Tx,
  issue: IssueRow,
  rows: readonly FeedbackRow[],
  scopes?: readonly ScopeChangeRow[],
): Promise<FeedbackApplication[]> {
  if (rows.length === 0) return [];
  const scopeRows =
    scopes ??
    (await scopeChangesRepo.listByFeedbackIds(
      tx,
      rows.map((row) => row.id),
    ));
  const scopeByFeedback = new Map(scopeRows.map((row) => [row.feedbackId, row]));
  const spec = (await specsRepo.currentVersionsByIssue(tx, [issue.id])).get(issue.id) ?? null;
  return rows.map((feedback) => {
    // O do revisor (feature 014) só é liberado quando aceito: não tem override nem `ScopeChange`.
    const release = feedbackRelease({
      outcome: feedback.outcome,
      scopeChangeStatus: scopeByFeedback.get(feedback.id)?.status ?? null,
    });
    return {
      feedback,
      release,
      pending: isFeedbackPendingApplication({
        release,
        checkpoint: feedback.checkpoint,
        resultingSpecVersion: feedback.resultingSpecVersion,
        createdAt: feedback.createdAt,
        currentSpecVersionCreatedAt: spec?.createdAt ?? null,
        issueState: issue.state,
      }),
    };
  });
}

/** Feedbacks liberados e ainda sem versão que a tarefa pode aplicar agora, do mais antigo para o mais novo. */
export async function pendingFeedbackApplications(
  tx: Tx,
  issue: IssueRow,
): Promise<FeedbackApplication[]> {
  const rows = await feedbacksRepo.listUnappliedByIssue(tx, issue.id);
  return (await feedbackApplications(tx, issue, rows)).filter((item) => item.pending);
}

/** `Feedback` do contrato para os feedbacks de uma tarefa, na ordem recebida. */
export async function presentFeedbacks(
  tx: Tx,
  issue: IssueRow,
  rows: readonly FeedbackRow[],
): Promise<Feedback[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const overrides = await overridesRepo.listByFeedbackIds(tx, ids);
  const scopes = await scopeChangesRepo.listByFeedbackIds(tx, ids);
  const users = await usersOf(tx, [
    ...rows.map((row) => row.authorUserId),
    ...overrides.flatMap((row) => [row.requestedBy, row.decidedBy]),
    ...scopes.map((row) => row.decidedBy),
  ]);
  const targets = await feedbacksRepo.findConflictTargets(tx, targetIds(rows, overrides));
  const applications = await feedbackApplications(tx, issue, rows, scopes);
  return rows.map((row, index) => {
    const scope = scopes.find((item) => item.feedbackId === row.id);
    return {
      id: row.id,
      checkpoint: row.checkpoint,
      source: row.source,
      author: row.authorUserId ? (users.get(row.authorUserId) ?? null) : null,
      reviewerLogin: row.reviewerLogin,
      reviewUrl: row.externalReviewUrl,
      body: row.body,
      outcome: row.outcome,
      conflicts: row.conflicts.map((conflict) => toConflict(conflict, targets)),
      warningJustification: row.warningJustification,
      scopeChange: scope ? toScopeChange(scope, row, issue, users) : null,
      // Pedido do revisor que muda o escopo (feature 014, P2): os critérios ficam no feedback, sem `ScopeChange`.
      ...(row.source === "reviewer" && row.outcome === "scope_change"
        ? { affectedAcceptanceCriteria: row.scopeVerdict?.affectedAcceptanceCriteria ?? [] }
        : {}),
      overrides: overrides
        .filter((item) => item.feedbackId === row.id)
        .map((item) => toOverride(item, row, issue, users, targets)),
      resultingSpecVersion: row.resultingSpecVersion,
      pendingApplication: applications[index]!.pending,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

export async function presentOverrides(
  tx: Tx,
  views: readonly OverrideView[],
): Promise<Override[]> {
  if (views.length === 0) return [];
  const rows = views.map((view) => view.override);
  const users = await usersOf(
    tx,
    rows.flatMap((row) => [row.requestedBy, row.decidedBy]),
  );
  const targets = await feedbacksRepo.findConflictTargets(tx, targetIds([], rows));
  return views.map((view) => toOverride(view.override, view.feedback, view.issue, users, targets));
}

export async function presentScopeChanges(
  tx: Tx,
  views: readonly ScopeChangeView[],
): Promise<ScopeChange[]> {
  if (views.length === 0) return [];
  const users = await usersOf(
    tx,
    views.map((view) => view.scopeChange.decidedBy),
  );
  return views.map((view) => toScopeChange(view.scopeChange, view.feedback, view.issue, users));
}
