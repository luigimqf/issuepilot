// Jobs que a API espera na feature 011 (`issue.context` e `rule_conflict.check`; ADR-0014) carregam conteúdo do
// tenant nos dados (o texto da spec) e no resultado (a descrição e os comentários da tarefa, as explicações do
// modelo). A API apaga o job assim que lê o resultado; o que termina depois do prazo ninguém lê, e o worker o
// apaga aqui. Sem isto, ele ficaria no Redis até outro job da mesma fila terminar (o `age` do BullMQ só é
// aplicado nessa hora), o que numa fila parada pode não acontecer nunca.
import { isSpecWaitJobExpired, SPEC_WAIT_JOBS } from "@issue-pilot/domain";

export interface FinishedJob {
  name: string;
  data: unknown;
  remove(): Promise<void>;
}

/** Apaga o job de espera que terminou (concluído ou falho) depois do prazo. Devolve se apagou. */
export async function removeAbandonedSpecJob(
  job: FinishedJob | undefined,
  now: number = Date.now(),
): Promise<boolean> {
  if (!job || !SPEC_WAIT_JOBS.includes(job.name)) return false;
  const data = job.data;
  if (typeof data !== "object" || data === null) return false;
  if (!isSpecWaitJobExpired(data as { expiresAt?: unknown }, now)) return false;
  await job.remove();
  return true;
}
