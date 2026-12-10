// Tarefas da pipeline (feature 009). Toda função recebe a transação de `withTenant`.
// `state` só muda por `applyTransition`, depois de a máquina de estados de packages/domain decidir: o UPDATE
// é condicional ao estado lido e o `issue.transitioned` é gravado na mesma transação.
import { and, asc, eq, lt, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { appendEvent, type AppendEventInput } from "../events.js";
import { issues } from "../schema/issues.js";

export type IssueRow = typeof issues.$inferSelect;
export type IssueStateValue = IssueRow["state"];
export type ExternalSyncStatusValue = "synced" | "pending" | "failed";

export type IssueInsert = Pick<
  IssueRow,
  | "id"
  | "tenantId"
  | "projectId"
  | "externalProvider"
  | "externalId"
  | "externalKey"
  | "externalUrl"
  | "title"
  | "issueType"
  | "state"
> &
  Partial<
    Pick<
      IssueRow,
      | "priority"
      | "assigneeUserId"
      | "stateChangedAt"
      | "previousState"
      | "gateIteration"
      | "externalSyncError"
      | "lastSyncedAt"
      | "branchName"
    >
  > & { externalSyncStatus?: ExternalSyncStatusValue };

/** Grava uma tarefa (importação da feature 010; testes da 009). */
export async function insertIssue(tx: Tx, values: IssueInsert): Promise<IssueRow> {
  const [row] = await tx
    .insert(issues)
    .values({ ...values, stateChangedAt: values.stateChangedAt ?? new Date() })
    .returning();
  return row!;
}

export async function findById(tx: Tx, issueId: string): Promise<IssueRow | null> {
  const [row] = await tx.select().from(issues).where(eq(issues.id, issueId));
  return row ?? null;
}

/** Tarefa pela chave do tracker (ex. `PAG-42`), no tenant da transação. */
export async function findByKey(tx: Tx, externalKey: string): Promise<IssueRow | null> {
  const [row] = await tx.select().from(issues).where(eq(issues.externalKey, externalKey));
  return row ?? null;
}

export async function findByExternalId(
  tx: Tx,
  provider: IssueRow["externalProvider"],
  externalId: string,
): Promise<IssueRow | null> {
  const [row] = await tx
    .select()
    .from(issues)
    .where(and(eq(issues.externalProvider, provider), eq(issues.externalId, externalId)));
  return row ?? null;
}

export interface TransitionEffectsValues {
  /** Chave ausente = não muda. */
  previousState?: IssueStateValue | null;
  resetGateIteration?: true;
}

export interface ApplyTransitionInput {
  /** A tarefa como foi lida: a transição só vale se o estado ainda for este. */
  issue: IssueRow;
  to: IssueStateValue;
  effects: TransitionEffectsValues;
  actor: Pick<AppendEventInput, "actorType" | "actorId" | "onBehalfOfUserId">;
  /** Detalhes do `issue.transitioned` (ex. `trigger`, `reason`), sem dados sensíveis. */
  payload: Record<string, unknown>;
}

/**
 * Muda o estado e grava o `issue.transitioned` na mesma transação. A sincronização volta a `pending`.
 * `null` = outra transição mudou o estado antes (nada é gravado).
 */
export async function applyTransition(
  tx: Tx,
  input: ApplyTransitionInput,
): Promise<IssueRow | null> {
  const { issue, effects } = input;
  const [row] = await tx
    .update(issues)
    .set({
      state: input.to,
      stateChangedAt: sql`now()`,
      externalSyncStatus: "pending",
      externalSyncError: null,
      updatedAt: sql`now()`,
      ...("previousState" in effects ? { previousState: effects.previousState ?? null } : {}),
      ...(effects.resetGateIteration ? { gateIteration: 0 } : {}),
    })
    .where(and(eq(issues.id, issue.id), eq(issues.state, issue.state)))
    .returning();
  if (!row) return null;
  await appendEvent(tx, {
    tenantId: issue.tenantId,
    eventType: "issue.transitioned",
    ...input.actor,
    projectId: issue.projectId,
    issueId: issue.id,
    fromState: issue.state,
    toState: input.to,
    payload: input.payload,
  });
  return row;
}

export type SyncResult = { status: "synced" } | { status: "failed"; error: string };

/**
 * Resultado da sincronização com o tracker. Só grava se o estado não mudou desde a leitura de `issue`
 * (uma transição no meio pede outra sincronização). Devolve se gravou.
 */
export async function markSyncResult(
  tx: Tx,
  issue: IssueRow,
  result: SyncResult,
): Promise<boolean> {
  const rows = await tx
    .update(issues)
    .set(
      result.status === "synced"
        ? {
            externalSyncStatus: "synced",
            externalSyncError: null,
            lastSyncedAt: sql`now()`,
            updatedAt: sql`now()`,
          }
        : { externalSyncStatus: "failed", externalSyncError: result.error, updatedAt: sql`now()` },
    )
    .where(
      and(
        eq(issues.id, issue.id),
        eq(issues.state, issue.state),
        // O Postgres guarda microssegundos e a leitura só traz milissegundos.
        sql`date_trunc('milliseconds', ${issues.stateChangedAt}) = ${issue.stateChangedAt.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: issues.id });
  return rows.length > 0;
}

/** O tracker divergiu do mapeamento (webhook): a tarefa volta a `pending` até o worker reaplicar. */
export async function markSyncPending(tx: Tx, issueId: string): Promise<void> {
  await tx
    .update(issues)
    .set({ externalSyncStatus: "pending", externalSyncError: null, updatedAt: sql`now()` })
    .where(eq(issues.id, issueId));
}

const failedIn = (projectId: string | null) =>
  projectId
    ? and(eq(issues.externalSyncStatus, "failed"), eq(issues.projectId, projectId))
    : eq(issues.externalSyncStatus, "failed");

/**
 * Tarefas `failed` do escopo (um projeto ou, com `null`, o tenant inteiro) voltam a `pending`. Devolve os
 * ids, para reenfileirar a sincronização depois do commit (o mapeamento foi salvo).
 */
export async function requeueFailedSync(tx: Tx, projectId: string | null): Promise<string[]> {
  const rows = await tx
    .update(issues)
    .set({ externalSyncStatus: "pending", externalSyncError: null, updatedAt: sql`now()` })
    .where(failedIn(projectId))
    .returning({ id: issues.id });
  return rows.map((row) => row.id);
}

/**
 * Estados (por projeto) com tarefa cuja sincronização falhou porque o status mapeado não existe mais no
 * tracker (`status_not_found`). Alimenta a saúde da configuração.
 */
export async function listStaleMappedStates(
  tx: Tx,
  projectId: string | null,
): Promise<Array<{ projectId: string; state: IssueStateValue }>> {
  return tx
    .selectDistinct({ projectId: issues.projectId, state: issues.state })
    .from(issues)
    .where(and(failedIn(projectId), eq(issues.externalSyncError, "status_not_found")));
}

/** Tarefas do tenant em `spec_generating` desde antes de `before` (timeout de 2 h), da mais antiga à mais nova. */
export async function listSpecGeneratingSince(tx: Tx, before: Date): Promise<string[]> {
  const rows = await tx
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.state, "spec_generating"), lt(issues.stateChangedAt, before)))
    .orderBy(asc(issues.stateChangedAt));
  return rows.map((row) => row.id);
}
