// Jobs da fila `workflow` (feature 009): sincronização com o issue tracker, comentários, eventos de
// webhook, timeout de `spec_generating`, varredura das sincronizações pendentes e retenção das entregas.
// A API enfileira depois do commit; o worker processa (apps/worker/src/workflow).
import { SYNC_MAX_ATTEMPTS } from "./sync.js";

export const WORKFLOW_QUEUE = "workflow";

export const ISSUE_SYNC_JOB = "issue.sync";
export const ISSUE_COMMENT_JOB = "issue.comment";
export const WEBHOOK_EVENTS_JOB = "webhook.process";
export const SPEC_GENERATING_TIMEOUT_JOB = "issues.spec_generating.timeout";
export const ISSUE_SYNC_SWEEP_JOB = "issues.sync.sweep";
export const WEBHOOK_DELIVERIES_PURGE_JOB = "webhooks.deliveries.purge";

/** Sincronização pendente há mais tempo que isto é reenfileirada pela varredura. */
export const ISSUE_SYNC_STALE_MS = 15 * 60_000;
/** Retenção de `webhook_deliveries`. */
export const WEBHOOK_DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface IssueSyncJobData {
  tenantId: string;
  issueId: string;
}

export interface IssueCommentJobData {
  tenantId: string;
  issueId: string;
  /** Id gerado pela API: liga o pedido (`issue.comment_requested`) ao resultado. */
  commentId: string;
  /** O texto só vive no job; nunca vai para evento nem para log. */
  body: string;
  /** Feedback de que o comentário nasceu (feature 012): o worker grava nele o id do comentário publicado. */
  feedbackId?: string;
  /**
   * O job entrou na fila dentro da transação que grava o `issue.comment_requested` (feature 012): o worker
   * só publica depois de achar o evento. Sem ele (a transação não terminou, ou a API caiu antes do commit),
   * tenta de novo e, na última tentativa, desiste sem publicar.
   */
  awaitsRequestEvent?: boolean;
}

/** Evento do fornecedor já normalizado pelo `WebhookHandler` (só ids, status e labels). */
export interface WebhookJobEvent {
  type: string;
  externalId: string;
  data: Record<string, unknown>;
}

export interface WebhookEventsJobData {
  tenantId: string;
  /** Linha de `webhook_deliveries` que o worker fecha (`processed` ou `ignored`). */
  deliveryRowId: string;
  provider: "jira" | "github";
  events: WebhookJobEvent[];
}

/** Sem `tenantId`, o job olha todos os tenants (agendado); com ele, só aquele (testes de aceite). */
export interface SpecTimeoutJobData {
  tenantId?: string;
}

/**
 * 8 tentativas com a espera de `syncBackoffMs` (estratégia `custom` registrada no worker: o exponencial do
 * BullMQ não tem teto).
 */
export const ISSUE_SYNC_JOB_OPTIONS = {
  attempts: SYNC_MAX_ATTEMPTS,
  backoff: { type: "custom" },
  removeOnComplete: true,
  removeOnFail: true,
} as const;

/**
 * Espera antes da primeira tentativa do comentário: se o enfileiramento passar do tempo limite (a API responde
 * 503) e o job chegar ao Redis depois, a API tem esse tempo para retirá-lo antes de ele rodar.
 */
export const ISSUE_COMMENT_START_DELAY_MS = 5_000;

export const ISSUE_COMMENT_JOB_OPTIONS = {
  ...ISSUE_SYNC_JOB_OPTIONS,
  delay: ISSUE_COMMENT_START_DELAY_MS,
} as const;

/** O processamento da entrega só lê o banco e enfileira: poucas tentativas, espera curta. */
export const WEBHOOK_EVENTS_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 5_000 },
  removeOnComplete: true,
  removeOnFail: true,
} as const;

// ── Entrada na pipeline (feature 010, ADR-0013) ──

/** Relê uma tarefa no tracker e decide a entrada ou a revalidação da DoR. */
export const ISSUE_INTAKE_JOB = "issue.intake";
/** Importa e revalida as tarefas atribuídas a um usuário (`GET /issues?assignee=me`). */
export const ASSIGNED_INTAKE_JOB = "issues.intake.assigned";

export type IntakeTrigger = "webhook" | "list" | "api";

export interface IssueIntakeJobData {
  tenantId: string;
  /** Chave da tarefa no tracker (ex. `PAG-42`). */
  issueKey: string;
}

export interface AssignedIntakeJobData {
  tenantId: string;
  userId: string;
}

/** `not_found`: a tarefa não existe no tracker ou a integração não a enxerga. */
export type IssueIntakeJobResult = { status: "ok" | "not_found" | "tracker_unavailable" };
export type AssignedIntakeJobResult = {
  status: "ok" | "account_not_linked" | "tracker_unavailable";
};

/**
 * Uma tentativa: quem pediu está esperando a resposta, e o próximo pedido refaz a leitura. Sem id próprio:
 * cada pedido é um job (com id fixo, o pedido seguinte ficaria esperando um job que já terminou). O
 * resultado fica um minuto no Redis, para quem espera conseguir lê-lo.
 */
export const ISSUE_INTAKE_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: { age: 60 },
  removeOnFail: { age: 60 },
} as const;
export const ASSIGNED_INTAKE_JOB_OPTIONS = ISSUE_INTAKE_JOB_OPTIONS;

/**
 * Deduplicação do `issues.intake.assigned` (opção `deduplication` do BullMQ): enquanto um job do usuário espera
 * ou roda, o pedido novo recebe o id dele e espera o mesmo job; a chave sai quando o job termina. Com o worker
 * parado, cada `list` acumulava um job, e todos liam o tracker quando ele voltava.
 */
export function assignedIntakeDeduplicationId(data: AssignedIntakeJobData): string {
  return `issues-intake-assigned-${data.tenantId}-${data.userId}`;
}

/**
 * Um job por tarefa: transições seguidas viram um job só (ele lê o estado na hora de rodar). O BullMQ não
 * aceita ":" no id.
 */
export const issueSyncJobId = (job: IssueSyncJobData) => `issue-sync-${job.issueId}`;
export const issueCommentJobId = (job: IssueCommentJobData) => `issue-comment-${job.commentId}`;
export const webhookEventsJobId = (job: WebhookEventsJobData) => `webhook-${job.deliveryRowId}`;
