// Job `issue.sync` (RF-014; feature 009): deixa o issue tracker igual ao mapeamento efetivo do estado atual
// da tarefa: o status mapeado (se houver) e as labels (saem as dos outros estados, entram as do atual, as
// demais ficam). Idempotente: lê o Jira e só escreve o que diverge. As chamadas ao Jira ficam fora da
// transação. Falha passageira relança (o BullMQ tenta de novo com `syncBackoffMs`); na última tentativa, ou
// em falha que não se resolve sozinha, a tarefa fica `failed` com o código do erro.
import {
  appendEvent,
  integrationsRepo,
  issuesRepo,
  projectsRepo,
  statusMappingsRepo,
  type IntegrationRow,
  type IssueRow,
} from "@issue-pilot/db";
import {
  planExternalSync,
  resolveEffectiveMapping,
  WORKFLOW_SYSTEM_ACTORS,
  type EffectiveStatusMapping,
  type ExternalSyncError,
  type ExternalSyncPlan,
  type IssueSyncJobData,
  type StatusMappingEntry,
} from "@issue-pilot/domain";
import type { IssueTrackerProvider } from "@issue-pilot/integrations";
import {
  isRecord,
  isUnrecoverable,
  isUuid,
  openIssueTracker,
  syncErrorOf,
  type TrackerDeps,
} from "./tracker.js";

export type IssueSyncDeps = TrackerDeps;

/** `skipped`: nada a fazer (tarefa inexistente, já sincronizada ou dados inválidos). */
export type IssueSyncOutcome = "synced" | "failed" | "skipped";

/** Vezes que o job reaplica dentro da mesma execução quando o estado muda no meio. */
const MAX_PASSES = 3;

interface SyncContext {
  issue: IssueRow;
  projectKey: string | null;
  mapping: EffectiveStatusMapping[];
  integration: IntegrationRow | null;
}

const SYSTEM = { actorType: "system", actorId: WORKFLOW_SYSTEM_ACTORS.sync } as const;

async function loadContext(
  deps: IssueSyncDeps,
  tenantId: string,
  issueId: string,
): Promise<SyncContext | null> {
  return deps.db.withTenant(tenantId, async (tx) => {
    const issue = await issuesRepo.findById(tx, issueId);
    if (!issue) return null;
    const rows = await statusMappingsRepo.listStatusMappings(tx, issue.projectId);
    const entries = (projectId: string | null): StatusMappingEntry[] =>
      rows
        .filter((row) => row.projectId === projectId)
        .map((row) => ({
          state: row.state,
          externalStatus: row.externalStatus,
          externalStatusName: row.externalStatusName,
          labels: row.labels,
        }));
    const project = await projectsRepo.findProject(tx, issue.projectId);
    return {
      issue,
      projectKey: project?.issueTrackerProjectKey ?? null,
      mapping: resolveEffectiveMapping(entries(null), entries(issue.projectId)),
      integration: await integrationsRepo.findIntegrationByProvider(tx, "jira"),
    };
  });
}

async function apply(
  tracker: IssueTrackerProvider,
  context: SyncContext,
): Promise<ExternalSyncPlan> {
  const { issue, mapping } = context;
  const current = await tracker.getIssue(issue.externalKey);
  const plan = planExternalSync({
    state: issue.state,
    mapping,
    current: { statusId: current.status.id, labels: current.labels },
  });
  if (plan.transition) await tracker.transition(issue.externalKey, plan.statusId!);
  if (plan.setLabels) await tracker.setLabels(issue.externalKey, plan.labels);
  return plan;
}

/**
 * O Jira recusou a transição: o status mapeado ainda existe no projeto? Se não, é o mapeamento que está
 * desatualizado (`status_not_found`, mostrado na saúde); se sim, o workflow do Jira não tem caminho.
 */
async function refineTransitionError(
  tracker: IssueTrackerProvider | null,
  context: SyncContext,
): Promise<ExternalSyncError> {
  const statusId = context.mapping.find((m) => m.state === context.issue.state)?.externalStatus;
  if (!tracker || !statusId) return "transition_unavailable";
  try {
    const statuses = await tracker.listStatuses(context.projectKey ?? undefined);
    return statuses.some((status) => status.id === statusId)
      ? "transition_unavailable"
      : "status_not_found";
  } catch {
    return "transition_unavailable";
  }
}

/** Grava a falha. `false` = o estado mudou no meio (a falha era do estado anterior; nada é gravado). */
async function markFailed(
  deps: IssueSyncDeps,
  context: SyncContext,
  error: ExternalSyncError,
): Promise<boolean> {
  const { issue } = context;
  return deps.db.withTenant(issue.tenantId, async (tx) => {
    if (!(await issuesRepo.markSyncResult(tx, issue, { status: "failed", error }))) return false;
    await appendEvent(tx, {
      tenantId: issue.tenantId,
      eventType: "issue.external_sync_failed",
      ...SYSTEM,
      projectId: issue.projectId,
      issueId: issue.id,
      payload: { state: issue.state, error },
    });
    return true;
  });
}

export async function processIssueSync(
  deps: IssueSyncDeps,
  data: IssueSyncJobData,
  options: { lastAttempt: boolean },
): Promise<IssueSyncOutcome> {
  if (!isRecord(data) || !isUuid(data.tenantId) || !isUuid(data.issueId)) return "skipped";
  const { tenantId, issueId } = data;
  // Na última tentativa do job, a falha passageira vira `failed`. Se o estado mudou no meio, o estado novo
  // não herda a falha: as passadas seguintes relançam, e a tarefa fica `pending` para a varredura (que a
  // reenfileira com as 8 tentativas).
  let lastAttempt = options.lastAttempt;

  for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
    const context = await loadContext(deps, tenantId, issueId);
    // Job repetido ou atrasado: outra execução já sincronizou (ou a tarefa já falhou de vez).
    if (!context || context.issue.externalSyncStatus !== "pending") return "skipped";
    const { issue } = context;

    let tracker: IssueTrackerProvider | null = null;
    let plan: ExternalSyncPlan;
    try {
      tracker = await openIssueTracker(deps, tenantId, context.integration);
      plan = await apply(tracker, context);
    } catch (error) {
      let code = syncErrorOf(error);
      if (!isUnrecoverable(code) && !lastAttempt) throw error;
      if (code === "transition_unavailable") code = await refineTransitionError(tracker, context);
      if (await markFailed(deps, context, code)) return "failed";
      // A tarefa mudou de estado enquanto o job falhava: tenta de novo com o estado de agora.
      lastAttempt = false;
      continue;
    }

    const marked = await deps.db.withTenant(tenantId, async (tx) => {
      if (!(await issuesRepo.markSyncResult(tx, issue, { status: "synced" }))) return false;
      await appendEvent(tx, {
        tenantId,
        eventType: "issue.external_synced",
        ...SYSTEM,
        projectId: issue.projectId,
        issueId: issue.id,
        // O que o Jira ficou mostrando: o status mapeado (nulo = só labels) e as labels.
        payload: { state: issue.state, statusId: plan.statusId, labels: plan.labels },
      });
      return true;
    });
    if (marked) return "synced";
    // A tarefa mudou de estado enquanto o job falava com o Jira: aplica de novo com o estado de agora (o
    // job da transição nova tem o mesmo id deste e não entrou na fila).
  }
  throw new Error("A tarefa mudou de estado durante a sincronização; nova tentativa.");
}

export interface IssueSyncCompletedDeps {
  db: Pick<IssueSyncDeps["db"], "withTenant">;
  enqueueIssueSync: (job: IssueSyncJobData) => Promise<void>;
}

/**
 * Depois de o job `issue.sync` terminar (evento `completed` do `Worker`, quando o job já saiu do Redis): se a
 * tarefa voltou a `pending` enquanto ele rodava, enfileira a sincronização de novo. É o caso da transição
 * gravada depois de o job marcar `synced`: o enfileiramento dela caiu no job ainda ativo (mesmo id) e não fez
 * nada. O job que falha de vez não passa por aqui: a varredura cobre, com o intervalo dela. Devolve se
 * enfileirou.
 */
export async function requeueIfPendingAfterSync(
  deps: IssueSyncCompletedDeps,
  data: unknown,
): Promise<boolean> {
  if (!isRecord(data) || !isUuid(data.tenantId) || !isUuid(data.issueId)) return false;
  const job = { tenantId: data.tenantId, issueId: data.issueId };
  const issue = await deps.db.withTenant(job.tenantId, (tx) =>
    issuesRepo.findById(tx, job.issueId),
  );
  if (issue?.externalSyncStatus !== "pending") return false;
  await deps.enqueueIssueSync(job);
  return true;
}
