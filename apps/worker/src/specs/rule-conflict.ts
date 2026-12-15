// Job `rule_conflict.check` (feature 011; ADR-0014): a validação de conflito de um texto (spec ou feedback)
// com as regras da empresa, pedida pela API, que espera o resultado. O julgamento, o consumo e o cache do
// veredito ficam em `@issue-pilot/rules`; aqui só os dados do job são conferidos (vêm do Redis).
// Com `subject: feedback` (feature 012), o julgamento inclui os trechos da base de conhecimento e os
// critérios de aceite da spec: a busca na base é a de `@issue-pilot/knowledge`, ligada aqui.
// O texto e a explicação são conteúdo do tenant: nunca vão para log.
import type { FeedbackConflictJudge, SpecConflictJudge } from "@issue-pilot/ai";
import type { Embedder } from "@issue-pilot/ai/embeddings";
import type { DbClient } from "@issue-pilot/db";
import {
  isSpecWaitJobExpired,
  RULE_CONFLICT_SUBJECTS,
  type RuleConflictJobData,
  type RuleConflictJobResult,
} from "@issue-pilot/domain";
import { searchKnowledge } from "@issue-pilot/knowledge";
import {
  checkFeedbackConflict,
  checkRuleConflict,
  type RuleConflictCache,
} from "@issue-pilot/rules";
import { isRecord, isUuid } from "../workflow/tracker.js";

export interface RuleConflictJobDeps {
  db: DbClient;
  judge: SpecConflictJudge;
  /** Juiz do feedback (regras, trechos da base e critérios de aceite; feature 012). */
  feedbackJudge: FeedbackConflictJudge;
  /** Embeddings da consulta à base de conhecimento, no julgamento do feedback. */
  embedder: Embedder;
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
  if (isSpecWaitJobExpired(data, (deps.now ?? Date.now)())) return { status: "unavailable" };
  if (data.subject === "feedback") {
    return checkFeedbackConflict(
      {
        db: deps.db,
        feedbackJudge: deps.feedbackJudge,
        cache: deps.cache,
        cacheTtlSeconds: deps.cacheTtlSeconds,
        onCacheError: deps.onCacheError,
        searchChunks: ({ tenantId, query, scopes, limit }) =>
          searchKnowledge({ db: deps.db, embedder: deps.embedder }, { tenantId, query, scopes, limit }),
      },
      data,
    );
  }
  return checkRuleConflict(deps, data);
}
