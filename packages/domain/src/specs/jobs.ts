// Jobs que a API enfileira e espera na feature 011 (ADR-0014): a releitura da tarefa no issue tracker para o
// contexto da spec e a validação de conflito com as regras. Os dois têm uma tentativa só (o dev está
// esperando) e o resultado some do Redis em um minuto: os dados e o resultado carregam conteúdo do tenant.
import type { RuleSeverity } from "../rules/rule.js";

/** Fila própria do julgamento interativo, para não esperar atrás das varreduras da fila `rules`. */
export const CONFLICTS_QUEUE = "conflicts";
export const RULE_CONFLICT_JOB = "rule_conflict.check";
/** Roda na fila `workflow`, como a entrada na pipeline. */
export const ISSUE_CONTEXT_JOB = "issue.context";

export const SPEC_WAIT_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: { age: 60 },
  removeOnFail: { age: 60 },
} as const;

/** Limites do que o worker lê do tracker para o contexto (existem também em `packages/contracts`). */
export const ISSUE_CONTEXT_LIMITS = { comments: 50, commentBody: 20_000 } as const;

export interface IssueContextJobData {
  tenantId: string;
  issueId: string;
}

export interface IssueContextComment {
  author: string;
  body: string;
  /** ISO 8601. */
  createdAt: string;
}

/** Conteúdo já com os segredos redigidos. */
export type IssueContextJobResult =
  | { status: "ok"; description: string; comments: IssueContextComment[] }
  | { status: "not_found" | "tracker_unavailable" };

export const RULE_CONFLICT_SUBJECTS = ["feedback", "spec"] as const;
export type RuleConflictSubject = (typeof RULE_CONFLICT_SUBJECTS)[number];

export interface RuleConflictJobData {
  tenantId: string;
  issueId: string;
  repositoryId: string;
  subject: RuleConflictSubject;
  /** Texto julgado (a spec ou o feedback). Conteúdo do tenant: nunca vai para log. */
  text: string;
  /**
   * Até quando alguém espera o veredito (epoch em ms; a API põe o fim da espera). Passado o prazo, o worker
   * descarta o job sem chamar a IA: a API já respondeu 503, e o dev repete o pedido.
   */
  expiresAt?: number;
}

/** O job do conflito chegou depois de a API desistir de esperar. */
export const isRuleConflictJobExpired = (job: Pick<RuleConflictJobData, "expiresAt">, now: number) =>
  job.expiresAt !== undefined && now > job.expiresAt;

export interface RuleConflictFinding {
  ruleVersionId: string;
  ruleTitle: string;
  ruleVersion: number;
  severity: RuleSeverity;
  explanation: string;
}

export type RuleConflictJobResult =
  | { status: "ok"; conflicts: RuleConflictFinding[] }
  /** A Claude API não respondeu, recusou ou devolveu saída inutilizável. */
  | { status: "unavailable" };

/** Padrão de `RULE_CONFLICT_CACHE_TTL_SECONDS`: por quanto tempo o veredito do mesmo texto vale. */
export const RULE_CONFLICT_CACHE_DEFAULT_TTL_SECONDS = 30 * 60;

export type RuleConflictVerdict = "ok" | "conflict" | "warning";

/** `conflict` com regra `blocker`; `warning` se só há regras `warning`; regras `info` não contam. */
export function ruleConflictVerdict(
  conflicts: ReadonlyArray<{ severity: RuleSeverity }>,
): RuleConflictVerdict {
  if (conflicts.some((conflict) => conflict.severity === "blocker")) return "conflict";
  if (conflicts.some((conflict) => conflict.severity === "warning")) return "warning";
  return "ok";
}
