// Jobs que a API enfileira e espera na feature 011 (ADR-0014): a releitura da tarefa no issue tracker para o
// contexto da spec e a validação de conflito com as regras. Os dois têm uma tentativa só (o dev está
// esperando) e carregam conteúdo do tenant nos dados e no resultado: a API apaga o job assim que lê o
// resultado, e o worker apaga o que termina depois do prazo (`expiresAt`), quando ninguém espera mais.
import type { RuleSeverity } from "../rules/rule.js";

/** Fila própria do julgamento interativo, para não esperar atrás das varreduras da fila `rules`. */
export const CONFLICTS_QUEUE = "conflicts";
export const RULE_CONFLICT_JOB = "rule_conflict.check";
/** Roda na fila `workflow`, como a entrada na pipeline. */
export const ISSUE_CONTEXT_JOB = "issue.context";

/**
 * O `age: 60` é só a reserva: o BullMQ apaga por idade apenas quando outro job da mesma fila termina, e a
 * limpeza de verdade é a da API e a do worker. `removeOnComplete: true` não serve: o job que termina antes de
 * a API conferir o estado (`waitUntilFinished`) sumiria, e a espera falharia com o resultado pronto.
 */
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
  /** Até quando a API espera (epoch em ms), como no `rule_conflict.check`. */
  expiresAt?: number;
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

/**
 * O job que a API espera (`issue.context` ou `rule_conflict.check`) passou do prazo: a API já respondeu 503.
 * Antes de rodar, o worker o descarta; depois de terminar, o apaga do Redis (os dados são do tenant).
 */
export const isSpecWaitJobExpired = (job: { expiresAt?: unknown }, now: number) =>
  typeof job.expiresAt === "number" && now > job.expiresAt;

/** Nomes dos jobs que a API enfileira e espera nesta feature. */
export const SPEC_WAIT_JOBS: readonly string[] = [ISSUE_CONTEXT_JOB, RULE_CONFLICT_JOB];

export interface RuleConflictFinding {
  ruleVersionId: string;
  ruleTitle: string;
  ruleVersion: number;
  severity: RuleSeverity;
  explanation: string;
}

/** Trecho da base de conhecimento que o feedback contraria (feature 012); barra como regra `blocker`. */
export interface DocumentConflictFinding {
  documentId: string;
  documentVersionId: string;
  title: string;
  version: number;
  explanation: string;
}

/** Mudança de escopo vista no feedback: os critérios de aceite da spec atual que ele altera ou remove. */
export interface ScopeChangeJobFinding {
  detected: boolean;
  affectedAcceptanceCriteria: string[];
  explanation: string | null;
}

/** Quantos trechos da base entram no julgamento de um feedback, e o tamanho máximo de cada um. */
export const FEEDBACK_CONFLICT_LIMITS = { chunks: 8, chunkContent: 4000 } as const;

export type RuleConflictJobResult =
  | {
      status: "ok";
      conflicts: RuleConflictFinding[];
      /** Só com `subject: feedback` (ausente na spec e em veredito guardado antes da feature 012). */
      documentConflicts?: DocumentConflictFinding[];
      scopeChange?: ScopeChangeJobFinding;
    }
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
