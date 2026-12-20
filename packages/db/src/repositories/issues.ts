// Tarefas da pipeline (feature 009). Toda função recebe a transação de `withTenant`.
// `state` só muda por `applyTransition`, depois de a máquina de estados de packages/domain decidir: o UPDATE
// é condicional ao estado lido e o `issue.transitioned` é gravado na mesma transação.
import { and, asc, count, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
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
      | "externalAssigneeId"
      | "stateChangedAt"
      | "previousState"
      | "gateIteration"
      | "externalSyncError"
      | "lastSyncedAt"
      | "branchName"
      | "dorResult"
      | "dorMissingFields"
      | "externalUpdatedAt"
      | "externalContentSha256"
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

/**
 * Tarefa pelo id. Com `lock: "update"` (salvar spec e aprovar o plano, feature 011), a linha fica travada até
 * o fim da transação: outra gravação da mesma tarefa espera e decide sobre o estado já gravado.
 */
export async function findById(
  tx: Tx,
  issueId: string,
  options: { lock?: "update" } = {},
): Promise<IssueRow | null> {
  const query = tx.select().from(issues).where(eq(issues.id, issueId));
  const [row] = options.lock ? await query.for(options.lock) : await query;
  return row ?? null;
}

/** Tarefa pela chave do tracker (ex. `PAG-42`), no tenant da transação. */
export async function findByKey(tx: Tx, externalKey: string): Promise<IssueRow | null> {
  const [row] = await tx.select().from(issues).where(eq(issues.externalKey, externalKey));
  return row ?? null;
}

/**
 * Tarefa pelo id no fornecedor. Com `lock: "update"` (a entrada na pipeline, feature 010), a linha fica
 * travada até o fim da transação: outra entrada ou transição da mesma tarefa espera.
 */
export async function findByExternalId(
  tx: Tx,
  provider: IssueRow["externalProvider"],
  externalId: string,
  options: { lock?: "update" } = {},
): Promise<IssueRow | null> {
  const query = tx
    .select()
    .from(issues)
    .where(and(eq(issues.externalProvider, provider), eq(issues.externalId, externalId)));
  const [row] = options.lock ? await query.for(options.lock) : await query;
  return row ?? null;
}

/**
 * Aprovação do checkpoint 2 (feature 014): guarda o ciclo de gates atual. Vale enquanto `gate_cycle` não
 * mudar; toda volta a `implementing` vinda de checkpoint abre um ciclo novo. `null` = a tarefa saiu de
 * `impl_review`.
 */
export async function approveImplementation(tx: Tx, issue: IssueRow): Promise<IssueRow | null> {
  const [row] = await tx
    .update(issues)
    .set({ implApprovedGateCycle: sql`${issues.gateCycle}`, updatedAt: sql`now()` })
    .where(and(eq(issues.id, issue.id), eq(issues.state, "impl_review")))
    .returning();
  return row ?? null;
}

export interface TransitionEffectsValues {
  /** Chave ausente = não muda. */
  previousState?: IssueStateValue | null;
  /** Zera a iteração de gates e abre um ciclo novo. */
  resetGateIteration?: true;
  /** Abre a próxima iteração de gates. */
  startGateIteration?: true;
}

export interface ApplyTransitionInput {
  /** A tarefa como foi lida: a transição só vale se o estado ainda for este. */
  issue: IssueRow;
  to: IssueStateValue;
  effects: TransitionEffectsValues;
  actor: Pick<AppendEventInput, "actorType" | "actorId" | "onBehalfOfUserId">;
  /** Detalhes do `issue.transitioned` (ex. `trigger`, `reason`), sem dados sensíveis. */
  payload: Record<string, unknown>;
  /** Branch dedicada, gravada na ida a `implementing` (feature 013); ausente = fica como está. */
  branchName?: string;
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
      externalSyncRequestedAt: sql`now()`,
      updatedAt: sql`now()`,
      ...("previousState" in effects ? { previousState: effects.previousState ?? null } : {}),
      ...(effects.resetGateIteration
        ? { gateIteration: 0, gateCycle: sql`${issues.gateCycle} + 1` }
        : {}),
      ...(effects.startGateIteration ? { gateIteration: sql`${issues.gateIteration} + 1` } : {}),
      ...(input.branchName !== undefined ? { branchName: input.branchName } : {}),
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
    .set({
      externalSyncStatus: "pending",
      externalSyncError: null,
      externalSyncRequestedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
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
    .set({
      externalSyncStatus: "pending",
      externalSyncError: null,
      externalSyncRequestedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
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

// ── Feature 010: entrada na pipeline e consulta ──

/** O que a entrada atualiza a partir do tracker (e o resultado da DoR). Chave ausente = fica como está. */
export type IssueMirrorPatch = Partial<
  Pick<
    IssueRow,
    | "title"
    | "issueType"
    | "priority"
    | "assigneeUserId"
    | "externalAssigneeId"
    | "externalUrl"
    | "externalUpdatedAt"
    | "externalContentSha256"
    | "dorResult"
    | "dorMissingFields"
  >
>;

/**
 * Atualiza o espelho da tarefa. Não muda o estado (isso é de `applyTransition`) nem o pedido de
 * sincronização: `updated_at` muda, e é por isso que a varredura compara `external_sync_requested_at`.
 */
export async function updateMirror(
  tx: Tx,
  issueId: string,
  patch: IssueMirrorPatch,
): Promise<IssueRow | null> {
  const [row] = await tx
    .update(issues)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(eq(issues.id, issueId))
    .returning();
  return row ?? null;
}

export interface ListIssuesFilter {
  /** Projetos que o usuário enxerga; `null` = todos os do tenant (papel no tenant inteiro). */
  projectIds: readonly string[] | null;
  /** Filtro pedido na consulta, além do limite acima. */
  projectId?: string;
  assigneeUserId?: string;
  states?: readonly IssueStateValue[];
  types?: ReadonlyArray<IssueRow["issueType"]>;
  page: number;
  pageSize: number;
}

/** Tarefas do tenant, da que mudou de estado há menos tempo para a mais antiga. */
export async function listIssues(
  tx: Tx,
  filter: ListIssuesFilter,
): Promise<{ rows: IssueRow[]; total: number }> {
  if (filter.projectIds?.length === 0) return { rows: [], total: 0 };
  const conditions: SQL[] = [];
  if (filter.projectIds) conditions.push(inArray(issues.projectId, [...filter.projectIds]));
  if (filter.projectId) conditions.push(eq(issues.projectId, filter.projectId));
  if (filter.assigneeUserId) conditions.push(eq(issues.assigneeUserId, filter.assigneeUserId));
  if (filter.states?.length) conditions.push(inArray(issues.state, [...filter.states]));
  if (filter.types?.length) conditions.push(inArray(issues.issueType, [...filter.types]));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const rows = await tx
    .select()
    .from(issues)
    .where(where)
    .orderBy(desc(issues.stateChangedAt), asc(issues.id))
    .limit(filter.pageSize)
    .offset((filter.page - 1) * filter.pageSize);
  const [{ total } = { total: 0 }] = await tx.select({ total: count() }).from(issues).where(where);
  return { rows, total };
}

/** Tarefa pela chave, só se estiver num projeto que o usuário enxerga (`null` = todos). */
export async function findVisibleByKey(
  tx: Tx,
  externalKey: string,
  projectIds: readonly string[] | null,
): Promise<IssueRow | null> {
  const row = await findByKey(tx, externalKey);
  if (!row) return null;
  return projectIds === null || projectIds.includes(row.projectId) ? row : null;
}
