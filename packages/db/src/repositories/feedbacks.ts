// Feedbacks (feature 012). Toda função recebe a transação de `withTenant`. O feedback nunca é apagado; depois
// de gravado só mudam o resultado (`rejected_conflict → overridden`), a versão que o aplicou e o id do
// comentário publicado no tracker.
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Tx } from "../client.js";
import { feedbacks, type FeedbackConflictJson, type ScopeVerdictJson } from "../schema/feedback.js";
import { knowledgeDocuments, knowledgeDocumentVersions } from "../schema/knowledge.js";
import { ruleVersions } from "../schema/rules.js";

export type FeedbackRow = typeof feedbacks.$inferSelect;
export type FeedbackInsert = typeof feedbacks.$inferInsert;
export type { FeedbackConflictJson, ScopeVerdictJson };

export async function insertFeedback(tx: Tx, values: FeedbackInsert): Promise<FeedbackRow> {
  const [row] = await tx.insert(feedbacks).values(values).returning();
  return row!;
}

/** Feedback pelo id. Com `lock: "update"`, a linha fica travada até o fim da transação. */
export async function findFeedback(
  tx: Tx,
  id: string,
  options: { lock?: "update" } = {},
): Promise<FeedbackRow | null> {
  const query = tx.select().from(feedbacks).where(eq(feedbacks.id, id));
  const [row] = options.lock ? await query.for(options.lock) : await query;
  return row ?? null;
}

/** Histórico da tarefa, do mais novo para o mais antigo. */
export async function listFeedbackByIssue(tx: Tx, issueId: string): Promise<FeedbackRow[]> {
  return tx
    .select()
    .from(feedbacks)
    .where(eq(feedbacks.issueId, issueId))
    .orderBy(desc(feedbacks.createdAt), desc(feedbacks.id));
}

/** O feedback mais recente do autor na tarefa que foi recusado por conflito (`--request-override`). */
export async function findLastRejectedByAuthor(
  tx: Tx,
  issueId: string,
  authorUserId: string,
): Promise<FeedbackRow | null> {
  const [row] = await tx
    .select()
    .from(feedbacks)
    .where(
      and(
        eq(feedbacks.issueId, issueId),
        eq(feedbacks.authorUserId, authorUserId),
        eq(feedbacks.outcome, "rejected_conflict"),
      ),
    )
    .orderBy(desc(feedbacks.createdAt), desc(feedbacks.id))
    .limit(1);
  return row ?? null;
}

/** Todos os overrides aprovados: o feedback recusado vira `overridden`. `null` = não estava recusado. */
export async function markOverridden(tx: Tx, id: string): Promise<FeedbackRow | null> {
  const [row] = await tx
    .update(feedbacks)
    .set({ outcome: "overridden" })
    .where(and(eq(feedbacks.id, id), eq(feedbacks.outcome, "rejected_conflict")))
    .returning();
  return row ?? null;
}

/** Grava a versão que aplicou o feedback. `false` = ele já tinha versão. */
export async function setResultingSpecVersion(
  tx: Tx,
  id: string,
  version: number,
): Promise<boolean> {
  const rows = await tx
    .update(feedbacks)
    .set({ resultingSpecVersion: version })
    .where(and(eq(feedbacks.id, id), isNull(feedbacks.resultingSpecVersion)))
    .returning({ id: feedbacks.id });
  return rows.length > 0;
}

export async function setExternalCommentId(tx: Tx, id: string, commentId: string): Promise<void> {
  await tx.update(feedbacks).set({ externalCommentId: commentId }).where(eq(feedbacks.id, id));
}

/** Feedback que nasceu de uma revisão do fornecedor (feature 014): a mesma revisão não gera outro. */
export async function findByReview(
  tx: Tx,
  issueId: string,
  externalReviewId: string,
): Promise<FeedbackRow | null> {
  const [row] = await tx
    .select()
    .from(feedbacks)
    .where(and(eq(feedbacks.issueId, issueId), eq(feedbacks.externalReviewId, externalReviewId)));
  return row ?? null;
}

/**
 * Feedbacks da tarefa que ainda não viraram versão e podem estar liberados (aceitos, com override ou de
 * mudança de escopo), do mais antigo para o mais novo. Quem decide se cada um está pendente de aplicação é
 * `isFeedbackPendingApplication`, do domínio.
 */
export async function listUnappliedByIssue(tx: Tx, issueId: string): Promise<FeedbackRow[]> {
  return tx
    .select()
    .from(feedbacks)
    .where(
      and(
        eq(feedbacks.issueId, issueId),
        isNull(feedbacks.resultingSpecVersion),
        inArray(feedbacks.outcome, ["accepted", "overridden", "scope_change"]),
      ),
    )
    .orderBy(asc(feedbacks.createdAt), asc(feedbacks.id));
}

export interface ConflictTargets {
  /** Por id da versão da regra. */
  rules: Map<string, { title: string; version: number }>;
  /** Por id da versão do documento. */
  documents: Map<string, { documentId: string; title: string; version: number }>;
}

/** Título e versão das regras e dos documentos citados em conflitos e overrides. */
export async function findConflictTargets(
  tx: Tx,
  ids: { ruleVersionIds: readonly string[]; documentVersionIds: readonly string[] },
): Promise<ConflictTargets> {
  const ruleIds = [...new Set(ids.ruleVersionIds)];
  const documentIds = [...new Set(ids.documentVersionIds)];
  const rules =
    ruleIds.length === 0
      ? []
      : await tx
          .select({ id: ruleVersions.id, title: ruleVersions.title, version: ruleVersions.version })
          .from(ruleVersions)
          .where(inArray(ruleVersions.id, ruleIds));
  const documents =
    documentIds.length === 0
      ? []
      : await tx
          .select({
            id: knowledgeDocumentVersions.id,
            documentId: knowledgeDocuments.id,
            title: knowledgeDocuments.title,
            version: knowledgeDocumentVersions.version,
          })
          .from(knowledgeDocumentVersions)
          .innerJoin(
            knowledgeDocuments,
            eq(knowledgeDocuments.id, knowledgeDocumentVersions.documentId),
          )
          .where(inArray(knowledgeDocumentVersions.id, documentIds));
  return {
    rules: new Map(rules.map((row) => [row.id, { title: row.title, version: row.version }])),
    documents: new Map(
      documents.map((row) => [
        row.id,
        { documentId: row.documentId, title: row.title, version: row.version },
      ]),
    ),
  };
}
