// Quality gates (RF-022; feature 013, ADR-0017). Pura: a API a chama com a tarefa travada, grava o resultado e
// faz a transição na mesma transação. Os gates rodam na máquina do dev; aqui só se decide sobre o que foi
// registrado.

/** Os quatro gates bloqueantes, na ordem em que rodam (existem também em `packages/contracts`). */
export const GATE_AGENTS = [
  "test_runner",
  "code_reviewer",
  "security_auditor",
  "acceptance_verifier",
] as const;
export type GateAgent = (typeof GATE_AGENTS)[number];

export const GATE_RESULTS = ["passed", "failed", "error"] as const;
export type GateResult = (typeof GATE_RESULTS)[number];

export const GATE_FINDING_SEVERITIES = ["critical", "major", "minor", "info"] as const;
export type GateFindingSeverity = (typeof GATE_FINDING_SEVERITIES)[number];

/** Achado de um gate: só referência (`arquivo:linha`, nome do teste), nunca código do cliente (spec 013, P8). */
export interface GateFindingRecord {
  severity: GateFindingSeverity;
  message: string;
  file?: string | null;
  line?: number | null;
  acceptanceCriterion?: string | null;
  evidence?: string | null;
}

export interface GateRunRecord {
  agent: GateAgent;
  result: GateResult;
  cycle: number;
  iteration: number;
  commitSha: string;
}

export interface GateRound {
  cycle: number;
  iteration: number;
}

/**
 * Os resultados que valem numa iteração, dos registrados em ordem de gravação: só os do commit mais recente. Um
 * commit novo no meio dos gates (sessão interrompida) faz os anteriores deixarem de contar.
 */
export function gateRunsOfRound<T extends GateRunRecord>(
  runs: readonly T[],
  round: GateRound,
): T[] {
  const current = runs.filter(
    (run) => run.cycle === round.cycle && run.iteration === round.iteration,
  );
  const commit = current.at(-1)?.commitSha;
  return current.filter((run) => run.commitSha === commit);
}

/** Os resultados que valeram em cada iteração: sem os de um commit que deixou de contar. */
export const countedGateRuns = <T extends GateRunRecord>(runs: readonly T[]): T[] =>
  runs.filter((run) => gateRunsOfRound(runs, run).includes(run));

/** Gates ainda sem resultado para o commit mais recente da iteração, na ordem em que rodam. */
export function pendingGates(runs: readonly GateRunRecord[], round: GateRound): GateAgent[] {
  const recorded = new Set(gateRunsOfRound(runs, round).map((run) => run.agent));
  return GATE_AGENTS.filter((agent) => !recorded.has(agent));
}

/**
 * Commit aprovado numa rodada: o dos quatro gates, todos `passed`. Nulo com gate faltando ou que não passou. É
 * com ele que o head da branch precisa bater na abertura do PR e no checkpoint 3 (feature 014).
 */
export function approvedGateCommit(
  runs: readonly GateRunRecord[],
  round: GateRound,
): string | null {
  const counted = gateRunsOfRound(runs, round);
  const passed = GATE_AGENTS.every((agent) =>
    counted.some((run) => run.agent === agent && run.result === "passed"),
  );
  return passed ? counted[0]!.commitSha : null;
}

export type GateRoundReason = "passed" | "failed" | "limit_reached" | "gate_error";

export type GateRoundDecision =
  | { decided: false; pending: GateAgent[] }
  | {
      decided: true;
      to: "impl_review" | "implementing" | "escalated";
      reason: GateRoundReason;
    };

/**
 * Com os quatro gates do mesmo commit registrados: algum `error` escala (a IA não corrige ferramenta ausente);
 * todos aprovados levam ao checkpoint 2; uma falha volta a `implementing` ou, com a iteração no limite do
 * tenant, escala.
 */
export function decideGateRound(
  input: GateRound & { runs: readonly GateRunRecord[]; limit: number },
): GateRoundDecision {
  const pending = pendingGates(input.runs, input);
  if (pending.length > 0) return { decided: false, pending };
  const results = new Set(gateRunsOfRound(input.runs, input).map((run) => run.result));
  if (results.has("error")) return { decided: true, to: "escalated", reason: "gate_error" };
  if (!results.has("failed")) return { decided: true, to: "impl_review", reason: "passed" };
  return input.iteration >= input.limit
    ? { decided: true, to: "escalated", reason: "limit_reached" }
    : { decided: true, to: "implementing", reason: "failed" };
}

/** Textos do 400 de um resultado que contradiz os próprios achados (quem os lê é o agente do gate). */
export const GATE_VALIDATION_MESSAGES = {
  passedWithCritical: "Um resultado aprovado não pode ter achado crítico.",
  missingCriterion: (criterion: string) => `Falta o item do critério ${criterion}.`,
  duplicateCriterion: (criterion: string) => `O critério ${criterion} aparece mais de uma vez.`,
  unknownCriterion: (criterion: string) => `O critério ${criterion} não existe na spec.`,
  passedWithoutEvidence: (criterion: string) =>
    `O critério ${criterion} está sem evidência: o resultado precisa ser failed.`,
} as const;

/**
 * O resultado combina com os achados? Pega erro do modelo que roda o gate, não fraude (ADR-0002). Devolve os
 * textos das contradições; vazio = consistente.
 */
export function validateGateRun(
  run: { agent: GateAgent; result: GateResult; findings: readonly GateFindingRecord[] },
  /** Critérios de aceite da versão atual da spec. */
  criteria: readonly string[],
): string[] {
  const M = GATE_VALIDATION_MESSAGES;
  if (run.agent === "code_reviewer" || run.agent === "security_auditor") {
    const critical = run.findings.some((finding) => finding.severity === "critical");
    return run.result === "passed" && critical ? [M.passedWithCritical] : [];
  }
  if (run.agent !== "acceptance_verifier" || run.result === "error") return [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const { acceptanceCriterion: criterion, evidence } of run.findings) {
    if (!criterion) continue;
    if (!criteria.includes(criterion)) errors.push(M.unknownCriterion(criterion));
    else if (seen.has(criterion)) errors.push(M.duplicateCriterion(criterion));
    else if (run.result === "passed" && !evidence?.trim())
      errors.push(M.passedWithoutEvidence(criterion));
    seen.add(criterion);
  }
  for (const criterion of criteria) {
    if (!seen.has(criterion)) errors.push(M.missingCriterion(criterion));
  }
  return errors;
}
