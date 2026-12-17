// Spec, versões e tarefas do plano (feature 011). Toda função recebe a transação de `withTenant`.
// `spec_versions` é somente inserção: cada `save_spec` grava uma versão nova (`insertSpecVersion`), que só
// entra se a versão base ainda é a atual. `specs.approved_version` só muda em `approveSpec`.
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { knowledgeDocumentVersions } from "../schema/knowledge.js";
import { ruleVersions } from "../schema/rules.js";
import {
  planTasks,
  specs,
  specVersions,
  type SpecAcceptanceCriterion,
  type SpecSources,
} from "../schema/specs.js";

export type SpecRow = typeof specs.$inferSelect;
export type SpecVersionRow = typeof specVersions.$inferSelect;
export type PlanTaskRow = typeof planTasks.$inferSelect;
export type { SpecAcceptanceCriterion, SpecSources };

export interface SpecView {
  spec: SpecRow;
  /** A versão atual. */
  current: SpecVersionRow;
  /** Todas as tarefas da spec, inclusive as invalidadas, em ordem de código (T-1, T-2… T-10). */
  tasks: PlanTaskRow[];
}

const taskOrder = sql`substring(${planTasks.code} from 3)::int`;

export async function listPlanTasks(tx: Tx, specId: string): Promise<PlanTaskRow[]> {
  return tx.select().from(planTasks).where(eq(planTasks.specId, specId)).orderBy(taskOrder);
}

/** Spec da tarefa com a versão atual e o plano; nula se a tarefa ainda não tem spec. */
export async function findSpecByIssue(tx: Tx, issueId: string): Promise<SpecView | null> {
  const [row] = await tx
    .select({ spec: specs, current: specVersions })
    .from(specs)
    .innerJoin(
      specVersions,
      and(eq(specVersions.specId, specs.id), eq(specVersions.version, specs.currentVersion)),
    )
    .where(eq(specs.issueId, issueId));
  if (!row) return null;
  return { ...row, tasks: await listPlanTasks(tx, row.spec.id) };
}

export async function findSpecVersion(
  tx: Tx,
  issueId: string,
  version: number,
): Promise<SpecVersionRow | null> {
  const [row] = await tx
    .select({ version: specVersions })
    .from(specVersions)
    .innerJoin(specs, eq(specs.id, specVersions.specId))
    .where(and(eq(specs.issueId, issueId), eq(specVersions.version, version)));
  return row?.version ?? null;
}

export interface NewPlanTask {
  id: string;
  code: string;
  description: string;
  coversAcceptanceCriteria: string[];
  expectedTests: string | null;
}

export interface SpecVersionInsert {
  /** Id da spec, usado só quando esta é a primeira versão. */
  specId: string;
  versionId: string;
  tenantId: string;
  issueId: string;
  /** Versão sobre a qual a nova foi escrita (0 = primeira). A nova é `baseVersion + 1`. */
  baseVersion: number;
  repositoryId: string;
  contentMd: string;
  planJson: Record<string, unknown>;
  contentSha256: string;
  acceptanceCriteria: SpecAcceptanceCriterion[];
  sources: SpecSources;
  createdBy: string;
  createdFromFeedbackId?: string | null;
  /** Tarefas novas desta versão (nascem `pending`). */
  addedTasks: NewPlanTask[];
  /** Códigos das tarefas que esta versão invalida. */
  invalidatedCodes: string[];
}

/**
 * Grava a versão `baseVersion + 1`: cria a spec na primeira, sobe `current_version` nas seguintes, grava as
 * tarefas novas e marca as invalidadas. `null` = a base não é mais a versão atual (outra sessão salvou antes,
 * ou a base nunca existiu): nada é gravado.
 */
export async function insertSpecVersion(
  tx: Tx,
  input: SpecVersionInsert,
): Promise<{ spec: SpecRow; version: SpecVersionRow } | null> {
  const version = input.baseVersion + 1;
  // A linha da spec primeiro: é ela que decide a corrida entre duas gravações sobre a mesma base.
  const [spec] =
    input.baseVersion === 0
      ? await tx
          .insert(specs)
          .values({
            id: input.specId,
            tenantId: input.tenantId,
            issueId: input.issueId,
            currentVersion: version,
          })
          .onConflictDoNothing()
          .returning()
      : await tx
          .update(specs)
          .set({ currentVersion: version, updatedAt: sql`now()` })
          .where(and(eq(specs.issueId, input.issueId), eq(specs.currentVersion, input.baseVersion)))
          .returning();
  if (!spec) return null;

  const [row] = await tx
    .insert(specVersions)
    .values({
      id: input.versionId,
      tenantId: input.tenantId,
      specId: spec.id,
      version,
      repositoryId: input.repositoryId,
      contentMd: input.contentMd,
      planJson: input.planJson,
      contentSha256: input.contentSha256,
      acceptanceCriteria: input.acceptanceCriteria,
      sources: input.sources,
      createdFromFeedbackId: input.createdFromFeedbackId ?? null,
      createdBy: input.createdBy,
    })
    .returning();

  if (input.invalidatedCodes.length > 0) {
    await tx
      .update(planTasks)
      .set({ status: "invalidated", invalidatedInVersion: version, updatedAt: sql`now()` })
      .where(and(eq(planTasks.specId, spec.id), inArray(planTasks.code, input.invalidatedCodes)));
  }
  if (input.addedTasks.length > 0) {
    await tx.insert(planTasks).values(
      input.addedTasks.map((task) => ({
        id: task.id,
        tenantId: input.tenantId,
        specId: spec.id,
        code: task.code,
        description: task.description,
        coversAcceptanceCriteria: task.coversAcceptanceCriteria,
        expectedTests: task.expectedTests,
        status: "pending" as const,
        introducedInVersion: version,
      })),
    );
  }
  return { spec, version: row! };
}

/** Conclui uma tarefa `pending` com o commit dela; `null` = não existe ou não está pendente. */
export async function completePlanTask(
  tx: Tx,
  specId: string,
  code: string,
  commitSha: string,
): Promise<PlanTaskRow | null> {
  const [row] = await tx
    .update(planTasks)
    .set({
      status: "done",
      completedAt: sql`now()`,
      completedCommitSha: commitSha,
      updatedAt: sql`now()`,
    })
    .where(
      and(eq(planTasks.specId, specId), eq(planTasks.code, code), eq(planTasks.status, "pending")),
    )
    .returning();
  return row ?? null;
}

/**
 * Registra a reversão de uma tarefa `invalidated` que já tinha sido concluída (o status não muda); `null` = não
 * há o que reverter.
 */
export async function revertPlanTask(
  tx: Tx,
  specId: string,
  code: string,
  commitSha: string,
): Promise<PlanTaskRow | null> {
  const [row] = await tx
    .update(planTasks)
    .set({ revertedAt: sql`now()`, revertedCommitSha: commitSha, updatedAt: sql`now()` })
    .where(
      and(
        eq(planTasks.specId, specId),
        eq(planTasks.code, code),
        eq(planTasks.status, "invalidated"),
        isNotNull(planTasks.completedAt),
        isNull(planTasks.revertedAt),
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Checkpoint 1: marca `version` como aprovada, só se ela ainda é a versão atual. `null` = outra versão foi
 * salva antes (nada é gravado).
 */
export async function approveSpec(
  tx: Tx,
  issueId: string,
  version: number,
): Promise<SpecRow | null> {
  const [row] = await tx
    .update(specs)
    .set({ approvedVersion: version, updatedAt: sql`now()` })
    .where(and(eq(specs.issueId, issueId), eq(specs.currentVersion, version)))
    .returning();
  return row ?? null;
}

/**
 * Número e data da versão atual da spec de cada tarefa que tem spec (para `externallyUpdatedSinceSpec`: a
 * tarefa foi editada no tracker depois dessa data).
 */
export async function currentVersionsByIssue(
  tx: Tx,
  issueIds: readonly string[],
): Promise<Map<string, { version: number; createdAt: Date }>> {
  if (issueIds.length === 0) return new Map();
  const rows = await tx
    .select({
      issueId: specs.issueId,
      version: specVersions.version,
      createdAt: specVersions.createdAt,
    })
    .from(specs)
    .innerJoin(
      specVersions,
      and(eq(specVersions.specId, specs.id), eq(specVersions.version, specs.currentVersion)),
    )
    .where(inArray(specs.issueId, [...issueIds]));
  return new Map(
    rows.map((row) => [row.issueId, { version: row.version, createdAt: row.createdAt }]),
  );
}

/** Das versões de regra citadas como fonte, as que não existem no tenant. */
export async function missingRuleVersionIds(tx: Tx, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const found = await tx
    .select({ id: ruleVersions.id })
    .from(ruleVersions)
    .where(inArray(ruleVersions.id, [...ids]));
  const known = new Set(found.map((row) => row.id));
  return ids.filter((id) => !known.has(id));
}

/** Das versões de documento citadas como fonte, as que não existem no tenant. */
export async function missingDocumentVersionIds(tx: Tx, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const found = await tx
    .select({ id: knowledgeDocumentVersions.id })
    .from(knowledgeDocumentVersions)
    .where(inArray(knowledgeDocumentVersions.id, [...ids]));
  const known = new Set(found.map((row) => row.id));
  return ids.filter((id) => !known.has(id));
}
