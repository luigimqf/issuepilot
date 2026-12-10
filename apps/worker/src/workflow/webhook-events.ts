// Job `webhook.process` (feature 009): a API já verificou a assinatura, conferiu o site, gravou a entrega e
// normalizou o payload. Aqui só se decide o que fazer: tarefa que está na pipeline e cujo status ou labels
// no Jira divergem do mapeamento do estado atual volta a `pending` e ganha um job de sincronização (mudança
// manual no Jira não altera o estado interno; RF-014). Tarefa criada ou editada (feature 010) vai para a
// entrada na pipeline (`issue-intake.ts`), que relê a tarefa no Jira. O resto fica `ignored`.
// A entrega traz o retrato da tarefa na hora do evento, e a nossa própria sincronização gera entregas: a
// transição chega com as labels de antes, porque as labels são aplicadas logo depois. Por isso a entrega não
// conta como divergência quando a sincronização da tarefa está pendente (o job lê o Jira na hora de rodar)
// nem quando o evento é anterior à última sincronização concluída (ela já deixou o Jira igual ao mapeado).
import {
  appendEvent,
  issuesRepo,
  statusMappingsRepo,
  webhookDeliveriesRepo,
  type DbClient,
} from "@issue-pilot/db";
import {
  planExternalSync,
  resolveEffectiveMapping,
  type IssueIntakeJobData,
  type IssueSyncJobData,
  type StatusMappingEntry,
  type WebhookEventsJobData,
} from "@issue-pilot/domain";
import type { IntakeContext, IntakeResult } from "./issue-intake.js";
import { isRecord, isUuid } from "./tracker.js";

export interface WebhookEventsDeps {
  db: DbClient;
  enqueueIssueSync: (job: IssueSyncJobData) => Promise<void>;
  /**
   * Entrada na pipeline para tarefa criada ou editada (feature 010): relê a tarefa no tracker e decide. Sem
   * ela, esses eventos são ignorados.
   */
  intakeIssue?: (data: IssueIntakeJobData, context: IntakeContext) => Promise<IntakeResult>;
  /** Falha ao enfileirar a sincronização (a varredura das tarefas `pending` cobre). */
  onEnqueueError?: (issueId: string, error: unknown) => void;
  /** O processamento falhou na última tentativa (a entrega fica `failed`). */
  onProcessingError?: (error: unknown) => void;
}

/** `failed`: o processamento falhou na última tentativa e a entrega ficou `failed` (código `internal`). */
export type WebhookEventsOutcome = "processed" | "ignored" | "failed" | "skipped";

const TRACKER_CHANGES = ["issue.status_changed", "issue.labels_changed"];
const INTAKE_EVENTS = ["issue.created", "issue.updated"];
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-[0-9]+$/;

/** Tarefas criadas ou editadas da entrega, uma por chave (a entrada relê a tarefa: basta uma vez). */
function intakeRequests(
  events: readonly unknown[],
): Array<{ issueKey: string; optInLabelRemoved: boolean }> {
  const byKey = new Map<string, boolean>();
  for (const event of events) {
    if (!isRecord(event) || !isRecord(event.data)) continue;
    const { type, externalId } = event;
    const { key, optInLabelRemoved } = event.data;
    if (typeof type !== "string" || !INTAKE_EVENTS.includes(type)) continue;
    if (typeof externalId !== "string" || externalId === "") continue;
    if (typeof key !== "string" || !ISSUE_KEY.test(key)) continue;
    byKey.set(key, (byKey.get(key) ?? false) || optInLabelRemoved === true);
  }
  return [...byKey].map(([issueKey, removed]) => ({ issueKey, optInLabelRemoved: removed }));
}

/**
 * Roda a entrada para cada tarefa criada ou editada e devolve quantas estão (ou entraram) na pipeline.
 * Tracker fora do ar é erro: o job tenta de novo, e na última tentativa a entrega fica `failed`.
 */
async function runIntake(
  deps: WebhookEventsDeps,
  tenantId: string,
  deliveryRowId: string,
  events: readonly unknown[],
): Promise<number> {
  if (!deps.intakeIssue) return 0;
  let known = 0;
  for (const request of intakeRequests(events)) {
    const result = await deps.intakeIssue(
      { tenantId, issueKey: request.issueKey },
      {
        trigger: "webhook",
        edited: true,
        optInLabelRemoved: request.optInLabelRemoved,
        // A entrega refeita depois de uma falha passa de novo por aqui: o evento da label sai uma vez.
        deliveryId: deliveryRowId,
      },
    );
    if (result.status === "tracker_unavailable") throw new Error("tracker_unavailable");
    if (result.status === "ok" && (result.outcome === "imported" || result.outcome === "updated")) {
      known += 1;
    }
  }
  return known;
}

/** Evento do Jira que este job trata: o id da tarefa, o status e as labels dela na hora do evento. */
function trackerChange(
  event: unknown,
): { externalId: string; statusId: string; labels: string[]; occurredAt: Date | null } | null {
  if (!isRecord(event) || !isRecord(event.data)) return null;
  const { type, externalId } = event;
  const { statusId, labels, occurredAt } = event.data;
  if (typeof type !== "string" || !TRACKER_CHANGES.includes(type)) return null;
  if (typeof externalId !== "string" || externalId === "") return null;
  if (typeof statusId !== "string" || statusId === "") return null;
  if (!Array.isArray(labels) || labels.some((label) => typeof label !== "string")) return null;
  const at = typeof occurredAt === "string" ? new Date(occurredAt) : null;
  return {
    externalId,
    statusId,
    labels: labels as string[],
    occurredAt: at && !Number.isNaN(at.getTime()) ? at : null,
  };
}

export async function processWebhookEvents(
  deps: WebhookEventsDeps,
  data: WebhookEventsJobData,
  options: { lastAttempt: boolean } = { lastAttempt: false },
): Promise<WebhookEventsOutcome> {
  if (
    !isRecord(data) ||
    !isUuid(data.tenantId) ||
    !isUuid(data.deliveryRowId) ||
    !Array.isArray(data.events)
  ) {
    return "skipped";
  }
  const { tenantId, deliveryRowId, provider, events } = data;

  let processed: { known: number; toSync: string[] };
  try {
    const jiraEvents = provider === "jira" ? events : [];
    // A entrada vem antes: a tarefa que acabou de entrar já nasce com a sincronização pendente, e a
    // comparação com o mapeamento (abaixo) não pede outra.
    const intakeKnown = await runIntake(deps, tenantId, deliveryRowId, jiraEvents);
    processed = await decide(deps.db, tenantId, deliveryRowId, jiraEvents, intakeKnown);
  } catch (error) {
    if (!options.lastAttempt) throw error;
    // Última tentativa: a entrega não fica presa em `received`. O Jira não reentrega o que recebeu 202, então
    // a divergência desta entrega só é corrigida na próxima entrega ou transição da tarefa.
    await deps.db.withTenant(tenantId, (tx) =>
      webhookDeliveriesRepo.finishDelivery(tx, deliveryRowId, {
        status: "failed",
        error: "internal",
      }),
    );
    deps.onProcessingError?.(error);
    return "failed";
  }
  const { known, toSync } = processed;

  // Depois do commit. Falha ao enfileirar não desfaz a entrega: a tarefa ficou `pending` e a varredura
  // `issues.sync.sweep` a reenfileira.
  for (const issueId of toSync) {
    try {
      await deps.enqueueIssueSync({ tenantId, issueId });
    } catch (error) {
      deps.onEnqueueError?.(issueId, error);
    }
  }
  return known > 0 ? "processed" : "ignored";
}

/**
 * Numa transação: as tarefas divergentes voltam a `pending` (com o evento) e a entrega é fechada. Devolve
 * quantas tarefas da entrega estão na pipeline e quais precisam de sincronização.
 */
async function decide(
  db: DbClient,
  tenantId: string,
  deliveryRowId: string,
  events: readonly unknown[],
  /** Tarefas da entrega que a entrada (feature 010) já achou ou pôs na pipeline. */
  intakeKnown: number,
): Promise<{ known: number; toSync: string[] }> {
  return db.withTenant(tenantId, async (tx) => {
    let knownIssues = intakeKnown;
    const diverged: string[] = [];
    for (const event of events) {
      const change = trackerChange(event);
      if (!change) continue;
      const issue = await issuesRepo.findByExternalId(tx, "jira", change.externalId);
      // Tarefa fora da pipeline: a entrada é da feature 010.
      if (!issue) continue;
      knownIssues += 1;
      // Já há sincronização a caminho: ela lê o status e as labels do Jira quando roda.
      if (issue.externalSyncStatus === "pending") continue;
      // Retrato anterior à última sincronização concluída (em geral, o aviso da nossa própria mudança).
      // Sem a hora do evento, vale o retrato.
      if (change.occurredAt && issue.lastSyncedAt && change.occurredAt <= issue.lastSyncedAt)
        continue;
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
      const plan = planExternalSync({
        state: issue.state,
        mapping: resolveEffectiveMapping(entries(null), entries(issue.projectId)),
        current: { statusId: change.statusId, labels: change.labels },
      });
      if (!plan.transition && !plan.setLabels) continue;
      await issuesRepo.markSyncPending(tx, issue.id);
      await appendEvent(tx, {
        tenantId,
        eventType: "issue.external_change_detected",
        actorType: "webhook",
        actorId: "jira",
        projectId: issue.projectId,
        issueId: issue.id,
        // O que divergiu, sem o conteúdo da tarefa.
        payload: { state: issue.state, status: plan.transition, labels: plan.setLabels },
      });
      diverged.push(issue.id);
    }
    await webhookDeliveriesRepo.finishDelivery(tx, deliveryRowId, {
      status: knownIssues > 0 ? "processed" : "ignored",
    });
    return { known: knownIssues, toSync: diverged };
  });
}
