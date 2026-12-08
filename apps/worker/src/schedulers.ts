// Jobs agendados do worker (varreduras e renovações). Eles olham o banco inteiro, de qualquer tenant: o
// worker do e2e, que roda com fornecedores fake no banco local compartilhado, não pode registrá-los (a
// varredura dele gravaria regras sugeridas fake e marcaria "Falhou" versões de tenants reais do banco local).

/** O que este módulo usa da fila do BullMQ (os testes passam uma simulada). */
export interface SchedulerQueue {
  upsertJobScheduler(
    id: string,
    repeat: { pattern: string; tz: string },
    template: { name: string },
  ): Promise<unknown>;
  removeJobScheduler(id: string): Promise<unknown>;
}

export interface SchedulerSpec {
  id: string;
  pattern: string;
  jobName: string;
}

/**
 * `WORKER_SCHEDULERS=off` desliga os jobs agendados. Só com `NODE_ENV=test`, como os fornecedores fake: fora
 * dos testes, um worker sem as varreduras deixaria ingestões e checagens paradas sem ninguém notar.
 */
export function schedulersEnabled(env: NodeJS.ProcessEnv): boolean {
  const value = env.WORKER_SCHEDULERS || "on";
  if (value === "on") return true;
  if (value !== "off") {
    throw new Error(`WORKER_SCHEDULERS inválido: "${value}". Use on ou off.`);
  }
  if (env.NODE_ENV !== "test") {
    throw new Error("WORKER_SCHEDULERS=off só é aceito com NODE_ENV=test.");
  }
  return false;
}

/**
 * Registra os agendamentos da fila ou, desligados, remove os que uma execução anterior deixou no Redis (o
 * agendamento vive lá, não no processo: só deixar de registrar não o tira).
 */
export async function syncSchedulers(
  queue: SchedulerQueue,
  schedulers: readonly SchedulerSpec[],
  enabled: boolean,
): Promise<void> {
  for (const scheduler of schedulers) {
    if (enabled) {
      await queue.upsertJobScheduler(
        scheduler.id,
        { pattern: scheduler.pattern, tz: "UTC" },
        { name: scheduler.jobName },
      );
    } else {
      await queue.removeJobScheduler(scheduler.id);
    }
  }
}
