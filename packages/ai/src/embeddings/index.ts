// Subcaminho `@issue-pilot/ai/embeddings`: só embeddings, sem a Claude API. É o único pedaço de
// `@issue-pilot/ai` que `packages/knowledge` importa e, por ele, o único que chega à API (ADR-0009).
import { EMBEDDING_DIMENSIONS, type Embedder } from "./embedder.js";
import { FakeEmbedder } from "./fake.js";
import { VoyageEmbedder } from "./voyage.js";

export {
  EMBEDDING_DIMENSIONS,
  EmbeddingsUnavailableError,
  type Embedder,
  type EmbeddingInputType,
  type EmbeddingResult,
} from "./embedder.js";
export {
  FAKE_EMBEDDINGS_MODEL,
  FAKE_EMBEDDINGS_PROVIDER,
  fakeEmbedding,
  fakeEmbeddingUsage,
  FakeEmbedder,
} from "./fake.js";
export {
  DEFAULT_VOYAGE_MODEL,
  VOYAGE_BATCH_SIZE,
  VOYAGE_EMBEDDINGS_URL,
  VOYAGE_PROVIDER,
  VOYAGE_TIMEOUT_MS,
  VoyageEmbedder,
  type VoyageEmbedderOptions,
} from "./voyage.js";
export { redactSecrets, SECRET_PLACEHOLDER, type RedactionResult } from "../secrets.js";
export type { AiUsage } from "../usage.js";

export type EmbeddingsEnv = Partial<
  Record<
    | "EMBEDDINGS_PROVIDER"
    | "EMBEDDINGS_MODEL"
    | "EMBEDDINGS_DIMENSIONS"
    | "EMBEDDINGS_FAKE_DELAY_MS"
    | "VOYAGE_API_KEY"
    | "NODE_ENV",
    string
  >
>;

/**
 * Embedder a partir do ambiente (.env.example). O fake só existe em teste, como o de integrações:
 * `EMBEDDINGS_PROVIDER=fake` fora de `NODE_ENV=test` impede a subida. A chave da Voyage só é exigida no
 * primeiro uso.
 */
export function createEmbedder(env: EmbeddingsEnv): Embedder {
  const provider = env.EMBEDDINGS_PROVIDER || "voyage";
  const dimensions = Number(env.EMBEDDINGS_DIMENSIONS || EMBEDDING_DIMENSIONS);
  if (dimensions !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `EMBEDDINGS_DIMENSIONS precisa ser ${EMBEDDING_DIMENSIONS}: é o tamanho da coluna knowledge_chunks.embedding.`,
    );
  }
  if (provider === "fake") {
    if (env.NODE_ENV !== "test") {
      throw new Error("EMBEDDINGS_PROVIDER=fake só é aceito com NODE_ENV=test.");
    }
    // Só no fake: atraso da ingestão, para o e2e ver o status intermediário na tela.
    const documentDelayMs = Number(env.EMBEDDINGS_FAKE_DELAY_MS || 0);
    if (!Number.isFinite(documentDelayMs) || documentDelayMs < 0) {
      throw new Error("EMBEDDINGS_FAKE_DELAY_MS precisa ser um número de milissegundos (>= 0).");
    }
    return new FakeEmbedder({ documentDelayMs });
  }
  if (provider !== "voyage") {
    throw new Error(`EMBEDDINGS_PROVIDER desconhecido: "${provider}" (use "voyage" ou "fake").`);
  }
  return new VoyageEmbedder({
    apiKey: env.VOYAGE_API_KEY,
    model: env.EMBEDDINGS_MODEL,
    dimensions,
  });
}
