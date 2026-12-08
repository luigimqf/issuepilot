// Embedder fake (EMBEDDINGS_PROVIDER=fake, só com NODE_ENV=test): determinístico, sem rede. O vetor conta
// as palavras do texto em posições fixas, então textos com palavras em comum ficam próximos e a busca por
// similaridade funciona nos testes.
import type { AiUsage } from "../usage.js";
import {
  EMBEDDING_DIMENSIONS,
  type Embedder,
  type EmbeddingInputType,
  type EmbeddingResult,
} from "./embedder.js";

export const FAKE_EMBEDDINGS_PROVIDER = "fake";
export const FAKE_EMBEDDINGS_MODEL = "fake-embeddings";

/** Palavras do texto, sem maiúsculas nem acentos; as de até 2 letras ficam de fora ("de", "ou", "e"). */
function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2);
}

/** FNV-1a de 32 bits: posição estável da palavra no vetor. */
function position(word: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) {
    hash ^= word.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % EMBEDDING_DIMENSIONS;
}

export function fakeEmbedding(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const tokens = words(text);
  for (const word of tokens) vector[position(word)]! += 1;
  // O pgvector não calcula cosseno de vetor nulo: texto sem palavras ganha uma posição fixa.
  if (tokens.length === 0) vector[0] = 1;
  return vector;
}

/** Consumo estável, proporcional ao tamanho dos textos (para os testes de `ai_usage_records`). */
export function fakeEmbeddingUsage(texts: readonly string[]): AiUsage {
  return {
    provider: FAKE_EMBEDDINGS_PROVIDER,
    model: FAKE_EMBEDDINGS_MODEL,
    inputTokens: texts.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0),
    outputTokens: 0,
  };
}

export class FakeEmbedder implements Embedder {
  /** Entradas recebidas, na ordem das chamadas. */
  readonly calls: Array<{ texts: string[]; inputType: EmbeddingInputType }> = [];
  private nextFailure: Error | null = null;

  /**
   * `documentDelayMs`: espera antes de responder aos embeddings de documento (a ingestão). O e2e usa para
   * a tela mostrar "Indexando" antes de "Indexado"; a busca (`query`) não espera.
   */
  constructor(private readonly options: { documentDelayMs?: number } = {}) {}

  /** A próxima chamada falha com este erro (uma vez). */
  failNext(error: Error): void {
    this.nextFailure = error;
  }

  async embed(texts: readonly string[], inputType: EmbeddingInputType): Promise<EmbeddingResult> {
    this.calls.push({ texts: [...texts], inputType });
    if (this.nextFailure) {
      const error = this.nextFailure;
      this.nextFailure = null;
      throw error;
    }
    const delay = this.options.documentDelayMs ?? 0;
    if (delay > 0 && inputType === "document") {
      await new Promise((done) => setTimeout(done, delay));
    }
    if (texts.length === 0) return { embeddings: [], usages: [] };
    return { embeddings: texts.map(fakeEmbedding), usages: [fakeEmbeddingUsage(texts)] };
  }
}
