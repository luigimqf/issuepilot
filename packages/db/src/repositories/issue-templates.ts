// Templates de tarefa (feature 004). Padrão do tenant (project_id nulo) e sobreposição por projeto; o template
// efetivo é resolvido no domínio (packages/domain). Toda função recebe a transação de `withTenant`.
import { asc, eq, isNull, or, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { issueTemplates, type IssueTemplateFieldJson } from "../schema/issue-templates.js";

export type IssueTemplateRow = typeof issueTemplates.$inferSelect;
export type IssueTypeValue = IssueTemplateRow["issueType"];
export type { IssueTemplateFieldJson };

/** Templates do padrão do tenant e, se informado, as sobreposições do projeto. */
export async function listTemplates(
  tx: Tx,
  scope: { projectId: string | null },
): Promise<IssueTemplateRow[]> {
  const where = scope.projectId
    ? or(isNull(issueTemplates.projectId), eq(issueTemplates.projectId, scope.projectId))
    : isNull(issueTemplates.projectId);
  return tx.select().from(issueTemplates).where(where).orderBy(asc(issueTemplates.createdAt));
}

export async function findTemplate(tx: Tx, id: string): Promise<IssueTemplateRow | null> {
  const [row] = await tx.select().from(issueTemplates).where(eq(issueTemplates.id, id));
  return row ?? null;
}

/** O único `issue_templates_scope_type_key` barra o segundo template do mesmo tipo no escopo. */
export async function insertTemplate(
  tx: Tx,
  values: {
    id: string;
    tenantId: string;
    projectId: string | null;
    issueType: IssueTypeValue;
    fields: IssueTemplateFieldJson[];
    createdBy: string;
  },
): Promise<IssueTemplateRow> {
  const [row] = await tx
    .insert(issueTemplates)
    .values({ ...values, version: 1 })
    .returning();
  return row!;
}

/** Troca os campos e soma 1 à versão no próprio UPDATE (duas edições simultâneas não perdem versão). */
export async function updateTemplateFields(
  tx: Tx,
  id: string,
  fields: IssueTemplateFieldJson[],
): Promise<IssueTemplateRow | null> {
  const [row] = await tx
    .update(issueTemplates)
    .set({ fields, version: sql`${issueTemplates.version} + 1`, updatedAt: sql`now()` })
    .where(eq(issueTemplates.id, id))
    .returning();
  return row ?? null;
}

export async function deleteTemplate(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx
    .delete(issueTemplates)
    .where(eq(issueTemplates.id, id))
    .returning({ id: issueTemplates.id });
  return rows.length > 0;
}
