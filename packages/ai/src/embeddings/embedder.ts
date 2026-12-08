// Embeddings da base de conhecimento atrás de uma interface (ADR-0007; feature 006). O pacote não conhece o
// banco: devolve os vetores e o consumo, e quem chama grava `ai_usage_records`.
import type { AiUsage } from "../usage.js";

/** `document` na ingestão dos trechos; `query` na consulta da busca. */
export type EmbeddingInputType = "document" | "query";

export interface EmbeddingResult {
  /** Um vetor por texto, na ordem recebida. */
  embeddings: number[][];
  /** Consumo de cada chamada ao fornecedor (uma por lote). */
  usages: AiUsage[];
}

export interface Embedder {
  embed(texts: readonly string[], inputType: EmbeddingInputType): Promise<EmbeddingResult>;
}

/** Dimensões do embedding: a coluna `knowledge_chunks.embedding` é `vector(1024)`. */
export const EMBEDDING_DIMENSIONS = 1024;

/**
 * O serviço de embeddings não respondeu de forma utilizável (rede, tempo esgotado, erro HTTP, resposta fora
 * do formato) ou o cliente não está configurado. A mensagem é sempre fixa: nunca leva o texto enviado nem o
 * corpo da resposta. `usages` traz o consumo dos lotes que responderam antes da falha (foram cobrados e
 * precisam ir para `ai_usage_records`).
 */
export class EmbeddingsUnavailableError extends Error {
  constructor(
    message: string,
    readonly usages: readonly AiUsage[] = [],
    /** Status HTTP do fornecedor, quando houve resposta. */
    readonly status?: number,
  ) {
    super(message);
    this.name = "EmbeddingsUnavailableError";
  }
}
