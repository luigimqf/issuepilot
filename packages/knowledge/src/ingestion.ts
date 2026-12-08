// Ingestão de uma versão de documento (feature 006): baixa o arquivo, extrai o texto, divide em trechos,
// troca segredos por um marcador, gera os embeddings e grava os trechos. Roda no worker.
// O consumo de toda chamada de embeddings que respondeu é gravado numa transação própria, antes dos trechos:
// vale também quando um lote seguinte falha.
import {
  EmbeddingsUnavailableError,
  redactSecrets,
  type AiUsage,
  type Embedder,
} from "@issue-pilot/ai/embeddings";
import {
  aiUsageRepo,
  appendEvent,
  knowledgeRepo,
  type DbClient,
  type KnowledgeVersionWithDocument,
  type NewChunkValues,
} from "@issue-pilot/db";
import {
  INGESTION_ERROR_MESSAGES,
  KNOWLEDGE_PROCESSING_STALE_MS,
  knowledgeEventPayload,
  suggestsRules,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { chunkDocument } from "./chunking.js";
import { extractText, NoTextError, UnreadableFileError } from "./extraction.js";
import type { KnowledgeMimeType } from "./file-kind.js";
import type { DocumentStorage } from "./storage/storage.js";

export interface IngestionDeps {
  db: DbClient;
  storage: DocumentStorage;
  embedder: Embedder;
}

export type IngestionFailureReason = "no_text" | "unreadable" | "unavailable";

export type IngestionResult =
  | {
      status: "indexed";
      documentId: string;
      versionId: string;
      chunks: number;
      /** Uma versão mais nova já estava indexada: esta fica no histórico, sem trechos. */
      superseded: boolean;
      /** O worker deve enfileirar a sugestão de regras para esta versão. */
      suggestRules: boolean;
    }
  | { status: "failed"; reason: IngestionFailureReason }
  /** Outra entrega do job já assumiu a versão, ou ela já terminou. */
  | { status: "skipped" };

/** Grava o consumo de embeddings numa transação própria. */
export async function recordEmbeddingUsage(
  db: DbClient,
  tenantId: string,
  usages: readonly AiUsage[],
): Promise<void> {
  if (usages.length === 0) return;
  await db.withTenant(tenantId, async (tx) => {
    for (const usage of usages) {
      await aiUsageRepo.insertAiUsage(tx, {
        id: uuidv7(),
        tenantId,
        operation: "embedding",
        provider: usage.provider,
        model: usage.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      });
    }
  });
}

/**
 * Indexa a versão. Idempotente: só quem passa a versão de `pending` para `processing` segue adiante.
 *
 * Falha definitiva (arquivo sem texto ou ilegível): a versão fica `failed` com o motivo e o evento
 * `knowledge.document_ingestion_failed`. Falha passageira (storage ou embeddings fora): a versão volta a
 * `pending` e o erro sobe, para o job tentar de novo; com `lastAttempt`, ela fica `failed` com o texto
 * genérico.
 */
export async function ingestDocumentVersion(
  deps: IngestionDeps,
  job: { tenantId: string; versionId: string },
  options: { lastAttempt?: boolean } = {},
): Promise<IngestionResult> {
  const { tenantId, versionId } = job;
  const claimed = await deps.db.withTenant(tenantId, (tx) =>
    knowledgeRepo.claimVersionForIngestion(
      tx,
      versionId,
      new Date(Date.now() - KNOWLEDGE_PROCESSING_STALE_MS),
    ),
  );
  if (!claimed) return { status: "skipped" };

  const fail = async (
    reason: IngestionFailureReason,
    message: string,
  ): Promise<IngestionResult> => {
    await deps.db.withTenant(tenantId, async (tx) => {
      const failed = await knowledgeRepo.markVersionFailed(tx, versionId, message);
      if (!failed) return;
      await appendEvent(
        tx,
        eventOf(tenantId, "knowledge.document_ingestion_failed", failed, { reason }),
      );
    });
    return { status: "failed", reason };
  };

  const mimeType = claimed.version.mimeType as KnowledgeMimeType;
  let chunks: NewChunkValues[];
  try {
    const bytes = await deps.storage.get(claimed.version.storageKey);
    const extracted = await extractText(bytes, mimeType);
    // Varredura de segredos antes do embedding; o trecho é gravado já com o marcador.
    const pieces = chunkDocument({ mimeType, ...extracted }).map((chunk) => ({
      ...chunk,
      content: redactSecrets(chunk.content).text,
    }));
    const { embeddings, usages } = await deps.embedder.embed(
      pieces.map((piece) => piece.content),
      "document",
    );
    await recordEmbeddingUsage(deps.db, tenantId, usages);
    chunks = pieces.map((piece, index) => ({
      id: uuidv7(),
      ordinal: piece.ordinal,
      heading: piece.heading,
      content: piece.content,
      embedding: embeddings[index]!,
    }));
  } catch (error) {
    if (error instanceof NoTextError) {
      return fail(
        "no_text",
        mimeType === "application/pdf"
          ? INGESTION_ERROR_MESSAGES.noText
          : INGESTION_ERROR_MESSAGES.emptyFile,
      );
    }
    if (error instanceof UnreadableFileError) {
      return fail("unreadable", INGESTION_ERROR_MESSAGES.unreadable);
    }
    // Falha passageira: o consumo dos lotes que responderam antes dela foi cobrado.
    if (error instanceof EmbeddingsUnavailableError) {
      await recordEmbeddingUsage(deps.db, tenantId, error.usages);
    }
    if (options.lastAttempt) return fail("unavailable", INGESTION_ERROR_MESSAGES.failed);
    await deps.db.withTenant(tenantId, (tx) => knowledgeRepo.releaseVersionForRetry(tx, versionId));
    throw error;
  }

  const indexed = await deps.db.withTenant(tenantId, async (tx) => {
    const result = await knowledgeRepo.markVersionIndexed(tx, versionId, chunks);
    if (!result) return null;
    await appendEvent(
      tx,
      eventOf(tenantId, "knowledge.document_indexed", result, {
        chunks: result.superseded ? 0 : chunks.length,
        ...(result.superseded ? { superseded: true } : {}),
      }),
    );
    return result;
  });
  if (!indexed) return { status: "skipped" };
  return {
    status: "indexed",
    documentId: indexed.document.id,
    versionId,
    chunks: indexed.superseded ? 0 : chunks.length,
    superseded: indexed.superseded,
    suggestRules:
      !indexed.superseded &&
      indexed.document.archivedAt === null &&
      suggestsRules(indexed.document.docType),
  };
}

function eventOf(
  tenantId: string,
  eventType: "knowledge.document_indexed" | "knowledge.document_ingestion_failed",
  { document, version }: KnowledgeVersionWithDocument,
  extra: Record<string, unknown>,
) {
  return {
    tenantId,
    eventType,
    actorType: "system" as const,
    actorId: null,
    projectId: document.projectId,
    payload: knowledgeEventPayload(document, version, extra),
  };
}
