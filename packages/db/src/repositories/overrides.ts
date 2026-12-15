// Pedidos de override (feature 012). Toda função recebe a transação de `withTenant`. Um pedido por conflito
// bloqueante do feedback (regra ou documento); a decisão só muda o que ainda está `requested`.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { feedbacks, overrides } from "../schema/feedback.js";
import { issues } from "../schema/issues.js";
import type { FeedbackRow } from "./feedbacks.js";
import type { IssueRow } from "./issues.js";

export type OverrideRow = typeof overrides.$inferSelect;
export type OverrideInsert = Omit<typeof overrides.$inferInsert, "status">;

/** O pedido com o feedback e a tarefa dele. */
export interface OverrideView {
  override: OverrideRow;
  feedback: FeedbackRow;
  issue: IssueRow;
}

/** Os pedidos de um feedback nascem todos `requested`. */
export async function insertOverrides(
  tx: Tx,
  rows: readonly OverrideInsert[],
): Promise<OverrideRow[]> {
  if (rows.length === 0) return [];
  return tx
    .insert(overrides)
    .values(rows.map((row) => ({ ...row, status: "requested" as const })))
    .returning();
}

const view = (tx: Tx) =>
  tx
    .select({ override: overrides, feedback: feedbacks, issue: issues })
    .from(overrides)
    .innerJoin(feedbacks, eq(feedbacks.id, overrides.feedbackId))
    .innerJoin(issues, eq(issues.id, feedbacks.issueId));

/** Com `lock: "update"`, só a linha do pedido fica travada (a da tarefa é travada por quem transiciona). */
export async function findOverride(
  tx: Tx,
  id: string,
  options: { lock?: "update" } = {},
): Promise<OverrideView | null> {
  const query = view(tx).where(eq(overrides.id, id));
  const [row] = options.lock ? await query.for(options.lock, { of: overrides }) : await query;
  return row ?? null;
}

/** Pedidos dos feedbacks, do mais antigo para o mais novo. */
export async function listByFeedbackIds(
  tx: Tx,
  feedbackIds: readonly string[],
): Promise<OverrideRow[]> {
  if (feedbackIds.length === 0) return [];
  return tx
    .select()
    .from(overrides)
    .where(inArray(overrides.feedbackId, [...feedbackIds]))
    .orderBy(asc(overrides.createdAt), asc(overrides.id));
}

/** Decide o pedido. `null` = ele não está mais `requested` (outra decisão venceu). */
export async function decideOverride(
  tx: Tx,
  id: string,
  decision: { status: "approved" | "denied"; decidedBy: string; note: string | null },
): Promise<OverrideRow | null> {
  const [row] = await tx
    .update(overrides)
    .set({
      status: decision.status,
      decidedBy: decision.decidedBy,
      decidedAt: sql`now()`,
      decisionNote: decision.note,
      updatedAt: sql`now()`,
    })
    .where(and(eq(overrides.id, id), eq(overrides.status, "requested")))
    .returning();
  return row ?? null;
}

/**
 * Fecha como negados os pedidos que ainda estão `requested` (os irmãos de um pedido negado). Sem decisor: é o
 * sistema que fecha.
 */
export async function closeRequested(tx: Tx, ids: readonly string[]): Promise<OverrideRow[]> {
  if (ids.length === 0) return [];
  return tx
    .update(overrides)
    .set({ status: "denied", decidedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(inArray(overrides.id, [...ids]), eq(overrides.status, "requested")))
    .returning();
}

/**
 * Lista para a tela Aprovações pendentes, do mais antigo para o mais novo. `projectIds` nulo = todos os
 * projetos; lista vazia = nenhum.
 */
export async function listOverrides(
  tx: Tx,
  filter: {
    status?: OverrideRow["status"];
    projectIds: readonly string[] | null;
    limit: number;
  },
): Promise<OverrideView[]> {
  if (filter.projectIds?.length === 0) return [];
  return view(tx)
    .where(
      and(
        filter.status ? eq(overrides.status, filter.status) : undefined,
        filter.projectIds ? inArray(issues.projectId, [...filter.projectIds]) : undefined,
      ),
    )
    .orderBy(asc(overrides.createdAt), asc(overrides.id))
    .limit(filter.limit);
}
