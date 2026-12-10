// Enfileiramento de `issue.sync` pelo worker (feature 009): um job por tarefa (o id barra a repetição). Uma
// transição (o timeout de `spec_generating`) recomeça o job que espera nova tentativa: ele roda na hora e com
// as 8 tentativas, em vez de herdar a espera e o contador da sincronização anterior. A varredura e o webhook
// não recomeçam: a varredura passa pelas tarefas `pending` a cada 10 minutos e, se recomeçasse, as tentativas
// nunca se esgotariam.
import {
  ISSUE_SYNC_JOB,
  ISSUE_SYNC_JOB_OPTIONS,
  issueSyncJobId,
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
