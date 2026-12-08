// Adapter da Voyage AI (`voyage-3.5`, 1024 dimensões; ADR-0007). Chamada REST por `fetch`, sem SDK:
// `POST /v1/embeddings` com `input`, `model`, `input_type` e `output_dimension`; a resposta traz `data`
// (um item por texto, com `index`) e `usage.total_tokens`.
import type { AiUsage } from "../usage.js";
import {
  EMBEDDING_DIMENSIONS,
  EmbeddingsUnavailableError,
  type Embedder,
  type EmbeddingInputType,
  type EmbeddingResult,
} from "./embedder.js";

export const VOYAGE_PROVIDER = "voyage";
/** Usado quando `EMBEDDINGS_MODEL` não está definido; o mesmo do .env.example. */
export const DEFAULT_VOYAGE_MODEL = "voyage-3.5";
export const VOYAGE_EMBEDDINGS_URL = "https://api.voyageai.com/v1/embeddings";
/**
 * Textos por chamada. A API aceita até 1.000 textos e 320 mil tokens por pedido; com trechos de ~800 tokens,
 * 64 por lote ficam bem abaixo do limite de tokens.
 */
export const VOYAGE_BATCH_SIZE = 64;
/** Tempo limite de cada chamada. A busca da API tem meta de p95 abaixo de 800 ms; a ingestão tenta de novo. */
export const VOYAGE_TIMEOUT_MS = 10_000;

export interface VoyageEmbedderOptions {
  apiKey?: string;
  model?: string;
  dimensions?: number;
  timeoutMs?: number;
  /** Os testes passam um `fetch` simulado, sem rede. */
  fetch?: typeof fetch;
}

interface VoyageResponse {
  data?: Array<{ embedding?: unknown; index?: unknown }>;
  usage?: { total_tokens?: unknown };
}

export class VoyageEmbedder implements Embedder {
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly dimensions: number;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: VoyageEmbedderOptions = {}) {
    this.apiKey = options.apiKey || undefined;
    this.model = options.model || DEFAULT_VOYAGE_MODEL;
    this.dimensions = options.dimensions ?? EMBEDDING_DIMENSIONS;
    this.timeoutMs = options.timeoutMs ?? VOYAGE_TIMEOUT_MS;
    this.fetchFn = options.fetch ?? fetch;
  }

  async embed(texts: readonly string[], inputType: EmbeddingInputType): Promise<EmbeddingResult> {
    const embeddings: number[][] = [];
    const usages: AiUsage[] = [];
    if (texts.length === 0) return { embeddings, usages };
    // A chave só é exigida no primeiro uso: API e worker sobem sem ela.
    if (!this.apiKey) {
      throw new EmbeddingsUnavailableError(
        "Variável VOYAGE_API_KEY não definida (veja .env.example).",
      );
    }
    for (let start = 0; start < texts.length; start += VOYAGE_BATCH_SIZE) {
      const batch = texts.slice(start, start + VOYAGE_BATCH_SIZE);
      const { vectors, usage } = await this.embedBatch(batch, inputType, usages);
      embeddings.push(...vectors);
      usages.push(usage);
    }
    return { embeddings, usages };
  }

  private async embedBatch(
    batch: readonly string[],
    inputType: EmbeddingInputType,
    usagesSoFar: readonly AiUsage[],
  ): Promise<{ vectors: number[][]; usage: AiUsage }> {
    const unavailable = (message: string, status?: number) =>
      new EmbeddingsUnavailableError(message, [...usagesSoFar], status);

    let response: Response;
    try {
      response = await this.fetchFn(VOYAGE_EMBEDDINGS_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          input: batch,
          model: this.model,
          input_type: inputType,
          output_dimension: this.dimensions,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Nunca a mensagem original: o erro de rede pode trazer detalhes do pedido.
      throw unavailable("O serviço de embeddings não respondeu.");
    }
    if (!response.ok) {
      throw unavailable(
        `O serviço de embeddings respondeu com erro (HTTP ${response.status}).`,
        response.status,
      );
    }

    let parsed: VoyageResponse;
    try {
      parsed = (await response.json()) as VoyageResponse;
    } catch {
      throw unavailable("O serviço de embeddings devolveu uma resposta fora do formato.");
    }
    const totalTokens = parsed.usage?.total_tokens;
    const usage: AiUsage = {
      provider: VOYAGE_PROVIDER,
      model: this.model,
      inputTokens: typeof totalTokens === "number" ? totalTokens : 0,
      outputTokens: 0,
    };
    const items = Array.isArray(parsed.data) ? parsed.data : [];
    const vectors = [...items]
      .sort((a, b) => Number(a.index) - Number(b.index))
      .map((item) => item.embedding);
    const valid =
      vectors.length === batch.length &&
      vectors.every(
        (vector) =>
          Array.isArray(vector) &&
          // Tamanho diferente do pedido (modelo trocado sem `output_dimension`): o banco recusaria o trecho.
          vector.length === this.dimensions &&
          vector.every((value) => typeof value === "number"),
      );
    if (!valid) {
      // A resposta veio e foi cobrada: o consumo dela vai junto no erro.
      throw new EmbeddingsUnavailableError(
        "O serviço de embeddings devolveu uma resposta fora do formato.",
        [...usagesSoFar, usage],
      );
    }
    return { vectors: vectors as number[][], usage };
  }
}
