// Mudanças de escopo (feature 012). Toda função recebe a transação de `withTenant`. Só uma mudança pendente
// por tarefa (índice único parcial); a decisão só muda a que ainda está `pending`.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { feedbacks, scopeChanges } from "../schema/feedback.js";
import { issues } from "../schema/issues.js";
import type { FeedbackRow } from "./feedbacks.js";
import type { IssueRow } from "./issues.js";

export type ScopeChangeRow = typeof scopeChanges.$inferSelect;
export type ScopeChangeInsert = Omit<typeof scopeChanges.$inferInsert, "status">;

/** A mudança com o feedback e a tarefa dela. */
export interface ScopeChangeView {
  scopeChange: ScopeChangeRow;
  feedback: FeedbackRow;
  issue: IssueRow;
}

/** Nasce `pending`. Outra pendente na mesma tarefa → `scope_changes_pending_issue_key` (23505). */
export async function insertScopeChange(
  tx: Tx,
  values: ScopeChangeInsert,
): Promise<ScopeChangeRow> {
  const [row] = await tx
    .insert(scopeChanges)
    .values({ ...values, status: "pending" })
    .returning();
  return row!;
}

const view = (tx: Tx) =>
  tx
    .select({ scopeChange: scopeChanges, feedback: feedbacks, issue: issues })
    .from(scopeChanges)
    .innerJoin(feedbacks, eq(feedbacks.id, scopeChanges.feedbackId))
    .innerJoin(issues, eq(issues.id, scopeChanges.issueId));

/** Com `lock: "update"`, só a linha da mudança fica travada. */
export async function findScopeChange(
  tx: Tx,
  id: string,
  options: { lock?: "update" } = {},
): Promise<ScopeChangeView | null> {
  const query = view(tx).where(eq(scopeChanges.id, id));
  const [row] = options.lock ? await query.for(options.lock, { of: scopeChanges }) : await query;
  return row ?? null;
}

export async function findPendingByIssue(tx: Tx, issueId: string): Promise<ScopeChangeRow | null> {
  const [row] = await tx
    .select()
    .from(scopeChanges)
    .where(and(eq(scopeChanges.issueId, issueId), eq(scopeChanges.status, "pending")));
  return row ?? null;
}

export async function listByFeedbackIds(
  tx: Tx,
  feedbackIds: readonly string[],
): Promise<ScopeChangeRow[]> {
  if (feedbackIds.length === 0) return [];
  return tx
    .select()
    .from(scopeChanges)
    .where(inArray(scopeChanges.feedbackId, [...feedbackIds]));
}

/** Decide a mudança. `null` = ela não está mais `pending`. */
export async function decideScopeChange(
  tx: Tx,
  id: string,
  decision: { status: "approved" | "rejected"; decidedBy: string; note: string | null },
): Promise<ScopeChangeRow | null> {
  const [row] = await tx
    .update(scopeChanges)
    .set({
      status: decision.status,
      decidedBy: decision.decidedBy,
      decidedAt: sql`now()`,
      decisionNote: decision.note,
      updatedAt: sql`now()`,
    })
    .where(and(eq(scopeChanges.id, id), eq(scopeChanges.status, "pending")))
    .returning();
  return row ?? null;
}

/**
 * O PO editou a tarefa no tracker e a Definition of Ready passou: a mudança pendente da tarefa fica
 * `resolved_in_tracker` (sem decisor). `null` = a tarefa não tinha mudança pendente.
 */
export async function resolvePendingInTracker(
  tx: Tx,
  issueId: string,
): Promise<ScopeChangeRow | null> {
  const [row] = await tx
    .update(scopeChanges)
    .set({ status: "resolved_in_tracker", decidedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(scopeChanges.issueId, issueId), eq(scopeChanges.status, "pending")))
    .returning();
  return row ?? null;
}

/**
 * Lista para a tela Aprovações pendentes, da mais antiga para a mais nova. `projectIds` nulo = todos os
 * projetos; lista vazia = nenhum.
 */
export async function listScopeChanges(
  tx: Tx,
  filter: {
    status?: ScopeChangeRow["status"];
    projectIds: readonly string[] | null;
    limit: number;
  },
): Promise<ScopeChangeView[]> {
  if (filter.projectIds?.length === 0) return [];
  return view(tx)
    .where(
      and(
        filter.status ? eq(scopeChanges.status, filter.status) : undefined,
        filter.projectIds ? inArray(issues.projectId, [...filter.projectIds]) : undefined,
      ),
    )
    .orderBy(asc(scopeChanges.createdAt), asc(scopeChanges.id))
    .limit(filter.limit);
}
