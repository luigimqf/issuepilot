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
 * espera crescente (1 e 2 minutos), para uma instabilidade curta da Claude API não deixar a versão pendente
 * até a varredura do dia seguinte. O job sai da fila ao terminar, com sucesso ou não, porque o id é por regra
 * e versão e a varredura diária precisa poder reenfileirar a mesma versão.
 */
export const RULE_CONSISTENCY_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 60_000 },
  removeOnComplete: true,
  removeOnFail: true,
} as const;

/**
 * Teto de tentativas, por versão, com resposta do modelo inutilizável (recusa, corte, saída fora do
 * formato): no teto, a varredura diária deixa a versão de lado até a regra ganhar versão ou ser aprovada.
 * Seis é o equivalente a duas rodadas completas do job (3 tentativas cada).
 */
export const RULE_CONSISTENCY_MAX_FAILURES = 6;

/** Id do job: um por regra e versão (o BullMQ ignora o segundo; não aceita ":" em id próprio). */
export function ruleConsistencyJobId(
  job: Pick<RuleConsistencyJobData, "ruleId" | "version">,
): string {
  return `rule-consistency_${job.ruleId}_v${job.version}`;
}

// ── Checagem `CLAUDE.md` × regra (feature 008; ADR-0007 e ADR-0011) ──

/** Compara o `CLAUDE.md` validado de um repositório com as regras ativas efetivas dele (fila `rules`). */
export const CLAUDE_MD_CONSISTENCY_CHECK_JOB = "claude_md.consistency.check";

/** O arquivo mudou (vínculo, revalidação ou push): compara com todas as regras efetivas do repositório. */
export interface ClaudeMdRepositoryJobData {
  tenantId: string;
  repositoryId: string;
}

/** Uma regra ganhou versão ou foi aprovada: compara só ela, nos repositórios em que vale. */
export interface ClaudeMdRuleJobData {
  tenantId: string;
  ruleId: string;
  /** Versão que motivou o job (a checagem sempre confere a versão atual). */
  version: number;
}

export type ClaudeMdConsistencyJobData = ClaudeMdRepositoryJobData | ClaudeMdRuleJobData;

export const isClaudeMdRepositoryJob = (
  job: ClaudeMdConsistencyJobData,
): job is ClaudeMdRepositoryJobData => "repositoryId" in job;

/** Mesmas opções da checagem regra × regra: 3 tentativas e saída da fila ao terminar. */
export const CLAUDE_MD_CONSISTENCY_JOB_OPTIONS = RULE_CONSISTENCY_JOB_OPTIONS;

/**
 * Espera do job do arquivo (`CLAUDE_MD_CONSISTENCY_DELAY_MS`): vários pushes seguidos viram um job só,
 * porque o id é por repositório e o conteúdo é lido na hora de processar.
 */
export const CLAUDE_MD_CONSISTENCY_DEFAULT_DELAY_MS = 60_000;

/** Id do job: um por repositório, ou um por regra e versão (o BullMQ não aceita ":" em id próprio). */
export function claudeMdConsistencyJobId(job: ClaudeMdConsistencyJobData): string {
  return isClaudeMdRepositoryJob(job)
    ? `claude-md-consistency_repo_${job.repositoryId}`
    : `claude-md-consistency_rule_${job.ruleId}_v${job.version}`;
}
