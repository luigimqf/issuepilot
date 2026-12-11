// Job `rule_conflict.check` (feature 011; ADR-0014): a validação de conflito de um texto (spec ou feedback)
// com as regras da empresa, pedida pela API, que espera o resultado. O julgamento, o consumo e o cache do
// veredito ficam em `@issue-pilot/rules`; aqui só os dados do job são conferidos (vêm do Redis).
// O texto e a explicação são conteúdo do tenant: nunca vão para log.
import type { SpecConflictJudge } from "@issue-pilot/ai";
import type { DbClient } from "@issue-pilot/db";
import {
  isRuleConflictJobExpired,
  RULE_CONFLICT_SUBJECTS,
  type RuleConflictJobData,
  type RuleConflictJobResult,
} from "@issue-pilot/domain";
import { checkRuleConflict, type RuleConflictCache } from "@issue-pilot/rules";
import { isRecord, isUuid } from "../workflow/tracker.js";

export interface RuleConflictJobDeps {
  db: DbClient;
  judge: SpecConflictJudge;
  cache?: RuleConflictCache;
  cacheTtlSeconds?: number;
  onCacheError?: (error: unknown) => void;
  /** Relógio (os testes o trocam). */
  now?: () => number;
}

function isJobData(data: unknown): data is RuleConflictJobData {
  return (
    isRecord(data) &&
    isUuid(data.tenantId) &&
    isUuid(data.issueId) &&
    isUuid(data.repositoryId) &&
    (RULE_CONFLICT_SUBJECTS as readonly unknown[]).includes(data.subject) &&
    typeof data.text === "string" &&
    data.text !== "" &&
    (data.expiresAt === undefined ||
      (typeof data.expiresAt === "number" && Number.isFinite(data.expiresAt)))
  );
}

export async function processRuleConflict(
  deps: RuleConflictJobDeps,
  data: RuleConflictJobData,
): Promise<RuleConflictJobResult> {
  if (!isJobData(data)) return { status: "unavailable" };
  // Ninguém espera mais (a API desistiu, ou o worker ficou parado e a fila acumulou): sem chamada paga.
  if (isRuleConflictJobExpired(data, (deps.now ?? Date.now)())) return { status: "unavailable" };
  return checkRuleConflict(deps, data);
}
