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
  KNOWLEDGE_MAX_INGESTION_CLAIMS,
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
 * Indexa a versão. Idempotente: só quem passa a versão de `pending` para `processing` segue adiante;
 * versão de documento arquivado não é assumida (fica na fila, fora da varredura).
 *
 * Falha definitiva (arquivo sem texto ou ilegível): a versão fica `failed` com o motivo e o evento
 * `knowledge.document_ingestion_failed`. Falha passageira (storage, embeddings ou a gravação dos trechos): a
 * versão volta a `pending` e o erro sobe, para o job tentar de novo; com `lastAttempt`, ela fica `failed`
 * com o texto genérico. Versão assumida mais de `KNOWLEDGE_MAX_INGESTION_CLAIMS` vezes (o worker caiu no meio
 * em todas) também fica `failed`, sem ser processada de novo.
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

  // Falha passageira: a versão volta para a fila e o erro sobe, para o job tentar de novo. Na última
  // tentativa, fica "Falhou" com o texto genérico (nunca presa em `processing`).
  const retryOrFail = async (error: unknown): Promise<IngestionResult> => {
    if (options.lastAttempt) return fail("unavailable", INGESTION_ERROR_MESSAGES.failed);
    await deps.db.withTenant(tenantId, (tx) => knowledgeRepo.releaseVersionForRetry(tx, versionId));
    throw error;
  };

  // Assumida vezes demais: o worker caiu no meio em todas elas. Encerra antes de baixar o arquivo de novo.
  if (claimed.version.ingestionAttempts > KNOWLEDGE_MAX_INGESTION_CLAIMS) {
    return fail("unavailable", INGESTION_ERROR_MESSAGES.failed);
  }

  // Uma versão mais nova já está indexada (a busca não volta para esta): a versão entra no histórico como
  // indexada, sem trechos e sem gastar embeddings. `indexed_version` nunca desce, então a conferência vale.
  const supersededAtClaim =
    claimed.document.indexedVersion !== null &&
    claimed.document.indexedVersion > claimed.version.version;

  const mimeType = claimed.version.mimeType as KnowledgeMimeType;
  let chunks: NewChunkValues[] = [];
  if (!supersededAtClaim) {
    try {
      const bytes = await deps.storage.get(claimed.version.storageKey);
      const extracted = await extractText(bytes, mimeType);
      // Varredura de segredos no texto inteiro, antes de dividir: a sobreposição entre trechos repete o fim
      // do trecho anterior, e um segredo cortado ali (um bloco PEM sem o BEGIN) escaparia da varredura por
      // trecho. `text` já é a junção das páginas, então a divisão do PDF não muda.
      const text = redactSecrets(extracted.text).text;
      const pieces = chunkDocument({ mimeType, text }).map((chunk) => ({
        ...chunk,
        content: redactSecrets(chunk.content).text,
      }));
      // Só títulos, sem corpo: não há o que indexar. Sem isto a versão ficaria "Indexado" sem trechos e
      // tiraria a versão anterior da busca.
      if (pieces.length === 0) throw new NoTextError();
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
      // O consumo dos lotes que responderam antes da falha foi cobrado.
      if (error instanceof EmbeddingsUnavailableError) {
        await recordEmbeddingUsage(deps.db, tenantId, error.usages);
      }
      return retryOrFail(error);
    }
  }

  let indexed: Awaited<ReturnType<typeof knowledgeRepo.markVersionIndexed>>;
  try {
    indexed = await deps.db.withTenant(tenantId, async (tx) => {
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
  } catch (error) {
    // Gravação recusada (banco fora, dado que o banco não aceita): sem isto a versão ficaria em
    // `processing`, e cada retomada da varredura geraria os embeddings de novo sem nunca chegar a "Falhou".
    return retryOrFail(error);
  }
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
