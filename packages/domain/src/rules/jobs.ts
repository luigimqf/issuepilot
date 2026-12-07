// Fila e jobs da checagem de consistência regra × regra (ADR-0007; spec 005). A API enfileira e o worker
// processa: os nomes e o formato do job ficam aqui, sem I/O, para os dois lados usarem os mesmos.

export const RULES_QUEUE = "rules";
/** Confere uma versão de regra contra as regras ativas que podem valer junto com ela. */
export const RULE_CONSISTENCY_CHECK_JOB = "rules.consistency.check";
/** Diário: reenfileira as regras ativas cuja versão atual ficou sem conferir. */
export const RULE_CONSISTENCY_SWEEP_JOB = "rules.consistency.sweep";

export interface RuleConsistencyJobData {
  tenantId: string;
  ruleId: string;
  /** Versão que motivou o job (a checagem sempre confere a versão atual). */
  version: number;
}

/**
 * Opções do job no BullMQ (objeto simples; quem enfileira é a API e a varredura do worker): 3 tentativas com
 * espera crescente. O job sai da fila ao terminar, com sucesso ou não, porque o id é por regra e versão e a
 * varredura diária precisa poder reenfileirar a mesma versão.
 */
export const RULE_CONSISTENCY_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 5_000 },
  removeOnComplete: true,
  removeOnFail: true,
} as const;

/** Id do job: um por regra e versão (o BullMQ ignora o segundo; não aceita ":" em id próprio). */
export function ruleConsistencyJobId(
  job: Pick<RuleConsistencyJobData, "ruleId" | "version">,
): string {
  return `rule-consistency_${job.ruleId}_v${job.version}`;
}
