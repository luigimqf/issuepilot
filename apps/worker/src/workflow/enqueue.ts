// Enfileiramento de `issue.sync` pelo worker (feature 009): um job por tarefa (o id barra a repetição). Uma
// transição (o timeout de `spec_generating`) recomeça o job que espera nova tentativa: ele roda na hora e com
// as 8 tentativas, em vez de herdar a espera e o contador da sincronização anterior. A varredura e o webhook
// não recomeçam: a varredura passa pelas tarefas `pending` a cada 10 minutos e, se recomeçasse, as tentativas
// nunca se esgotariam.
import {
  ISSUE_COMMENT_JOB,
  ISSUE_COMMENT_JOB_OPTIONS,
  ISSUE_SYNC_JOB,
  ISSUE_SYNC_JOB_OPTIONS,
  issueCommentJobId,
  issueSyncJobId,
  type IssueCommentJobData,
  type IssueSyncJobData,
} from "@issue-pilot/domain";
import type { Queue } from "bullmq";

export type IssueSyncQueue = Pick<Queue, "add" | "getJobState" | "remove">;

export interface IssueSyncEnqueueOptions {
  /** Transição: recomeça o job que espera nova tentativa. */
  restart?: boolean;
}

export async function enqueueIssueSync(
  queue: IssueSyncQueue,
  job: IssueSyncJobData,
  options: IssueSyncEnqueueOptions = {},
): Promise<void> {
  const jobId = issueSyncJobId(job);
  // Retirado só se ainda espera: se um worker o pegou nesse meio-tempo, `remove` devolve 0, o `add` abaixo
  // não faz nada e o job em execução aplica o estado novo (ele relê a tarefa).
  if (options.restart && (await queue.getJobState(jobId)) === "delayed") {
    await queue.remove(jobId);
  }
  await queue.add(ISSUE_SYNC_JOB, job, { ...ISSUE_SYNC_JOB_OPTIONS, jobId });
}

/**
 * Comentário ao PO pedido pela entrada na pipeline (feature 010): mesmo job e mesmas opções do comentário
 * pedido pela API (`issue.comment`, um job por comentário).
 */
export async function enqueueIssueComment(
  queue: Pick<Queue, "add">,
  job: IssueCommentJobData,
): Promise<void> {
  await queue.add(ISSUE_COMMENT_JOB, job, {
    ...ISSUE_COMMENT_JOB_OPTIONS,
    jobId: issueCommentJobId(job),
  });
}

/**
 * Retira o comentário enfileirado cujo `issue.comment_requested` não foi gravado. Só enquanto ele espera os
 * 5 s antes de rodar (como `WorkflowQueue.cancelComment` na API): job já ativo não é interrompido.
 */
export async function cancelIssueComment(
  queue: Pick<Queue, "getJobState" | "remove">,
  job: IssueCommentJobData,
): Promise<void> {
  const jobId = issueCommentJobId(job);
  if ((await queue.getJobState(jobId)) === "delayed") await queue.remove(jobId);
}
