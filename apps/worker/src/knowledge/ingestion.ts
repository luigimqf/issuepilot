// Fila `knowledge` (feature 006): ingestão de documentos, sugestão de regras e varredura.
// - `knowledge.ingest`: a API enfileira depois do commit do envio. Extrai, divide, gera embeddings e indexa.
// - `knowledge.rules.suggest`: o worker enfileira depois de indexar um documento de tipo elegível.
// - `knowledge.ingestion.sweep`: a cada 10 minutos; reenfileira ingestões paradas (Redis fora na hora de
//   enfileirar, worker que caiu no meio) e sugestões que ficaram sem rodar.
import type { RuleSuggester } from "@issue-pilot/ai";
import type { DbClient } from "@issue-pilot/db";
import {
  KNOWLEDGE_PENDING_STALE_MS,
  KNOWLEDGE_PROCESSING_STALE_MS,
  KNOWLEDGE_SUGGEST_STALE_MS,
  RULE_SUGGESTION_DOC_TYPES,
  type KnowledgeIngestJobData,
  type KnowledgeRulesSuggestJobData,
} from "@issue-pilot/domain";
import {
  ingestDocumentVersion,
  type DocumentStorage,
  type Embedder,
  type IngestionResult,
} from "@issue-pilot/knowledge";
import { suggestRulesFromDocument, type RuleSuggestionOutcome } from "@issue-pilot/rules";
import { log } from "../logger.js";
import { errorName } from "../rules/consistency.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export interface KnowledgeJobDeps {
  db: DbClient;
  storage: DocumentStorage;
  embedder: Embedder;
  ruleSuggester: RuleSuggester;
  /** Enfileira `knowledge.ingest` (usado pela varredura). */
  enqueueKnowledgeIngest: (job: KnowledgeIngestJobData) => Promise<void>;
  /** Enfileira `knowledge.rules.suggest` (depois da indexação e na varredura). */
  enqueueKnowledgeRulesSuggest: (job: KnowledgeRulesSuggestJobData) => Promise<void>;
}

/** Dados do job vêm do Redis: conferidos antes de usar. */
function parseIngestJob(data: unknown): KnowledgeIngestJobData {
  const job = (data ?? {}) as Partial<KnowledgeIngestJobData>;
  if (!isUuid(job.tenantId) || !isUuid(job.documentId) || !isUuid(job.versionId)) {
    throw new Error("Job de ingestão com dados inválidos.");
  }
  return { tenantId: job.tenantId, documentId: job.documentId, versionId: job.versionId };
}

function parseSuggestJob(data: unknown): KnowledgeRulesSuggestJobData {
  const job = (data ?? {}) as Partial<KnowledgeRulesSuggestJobData>;
  if (!isUuid(job.tenantId) || !isUuid(job.versionId)) {
    throw new Error("Job de sugestão de regras com dados inválidos.");
  }
  return { tenantId: job.tenantId, versionId: job.versionId };
}

/**
 * Indexa a versão. Falha passageira sobe para o BullMQ tentar de novo; na última tentativa a versão fica
 * `failed`. Depois de indexar um documento de tipo elegível, enfileira a sugestão de regras: se isso
 * falhar, só loga (a varredura encontra a versão sem `rules_suggested_at`).
 */
export async function processKnowledgeIngest(
  deps: KnowledgeJobDeps,
  data: unknown,
  attempt: { lastAttempt: boolean },
): Promise<IngestionResult> {
  const job = parseIngestJob(data);
  let result: IngestionResult;
  try {
    result = await ingestDocumentVersion(deps, job, attempt);
  } catch (error) {
    // Só o tipo do erro: a mensagem pode trazer parâmetros de consulta ou detalhes do arquivo.
    log("error", "falha na ingestão do documento", { ...job, error: errorName(error) });
    throw error;
  }
  log("info", "ingestão do documento", { ...job, ...result });
  if (result.status === "indexed" && result.suggestRules) {
    try {
      await deps.enqueueKnowledgeRulesSuggest({ tenantId: job.tenantId, versionId: job.versionId });
    } catch (error) {
      log("error", "falha ao enfileirar a sugestão de regras", { ...job, error: errorName(error) });
    }
  }
  return result;
}

/** Pede regras candidatas à IA para a versão indexada. Falha sem resposta sobe para nova tentativa. */
export async function processKnowledgeRulesSuggest(
  deps: KnowledgeJobDeps,
  data: unknown,
): Promise<RuleSuggestionOutcome> {
  const job = parseSuggestJob(data);
  try {
    const outcome = await suggestRulesFromDocument(
      { db: deps.db, suggester: deps.ruleSuggester },
      job,
    );
    log(outcome.status === "discarded" ? "warn" : "info", "sugestão de regras do documento", {
      ...job,
      ...outcome,
    });
    return outcome;
  } catch (error) {
    log("error", "falha na sugestão de regras do documento", { ...job, error: errorName(error) });
    throw error;
  }
}

/**
 * Reenfileira o que ficou parado: versões `pending` há mais de 5 minutos e `processing` há mais de 15 (de
 * documentos não arquivados) e versões indexadas de tipo elegível sem sugestão de regras há mais de 15. O id
 * do job é por versão: o que já está na fila não entra duas vezes.
 */
export async function sweepKnowledgeIngestion(
  deps: Pick<KnowledgeJobDeps, "db" | "enqueueKnowledgeIngest" | "enqueueKnowledgeRulesSuggest">,
  now: Date = new Date(),
): Promise<{ ingest: number; suggest: number }> {
  const entries = await deps.db.listKnowledgeVersionsToSweep({
    pendingBefore: new Date(now.getTime() - KNOWLEDGE_PENDING_STALE_MS),
    processingBefore: new Date(now.getTime() - KNOWLEDGE_PROCESSING_STALE_MS),
    suggestBefore: new Date(now.getTime() - KNOWLEDGE_SUGGEST_STALE_MS),
    suggestionDocTypes: RULE_SUGGESTION_DOC_TYPES,
  });
  const summary = { ingest: 0, suggest: 0 };
  for (const entry of entries) {
    try {
      if (entry.kind === "ingest") {
        await deps.enqueueKnowledgeIngest({
          tenantId: entry.tenantId,
          documentId: entry.documentId,
          versionId: entry.versionId,
        });
      } else {
        await deps.enqueueKnowledgeRulesSuggest({
          tenantId: entry.tenantId,
          versionId: entry.versionId,
        });
      }
      summary[entry.kind] += 1;
    } catch (error) {
      log("error", "falha ao reenfileirar na varredura da base de conhecimento", {
        tenantId: entry.tenantId,
        versionId: entry.versionId,
        kind: entry.kind,
        error: errorName(error),
      });
    }
  }
  return summary;
}
