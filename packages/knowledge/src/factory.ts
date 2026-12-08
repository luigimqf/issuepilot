// Storage e embedder a partir do ambiente, para a API e o worker. É por aqui que a API chega aos embeddings
// sem importar `@issue-pilot/ai` (ADR-0009).
import { createEmbedder, type Embedder, type EmbeddingsEnv } from "@issue-pilot/ai/embeddings";
import { createDocumentStorage, type StorageEnv } from "./storage/factory.js";
import type { DocumentStorage } from "./storage/storage.js";

export interface KnowledgeServices {
  storage: DocumentStorage;
  embedder: Embedder;
}

/**
 * Recusa `STORAGE_PROVIDER=fake` e `EMBEDDINGS_PROVIDER=fake` fora de `NODE_ENV=test`. As chaves (S3 e
 * Voyage) só são exigidas no primeiro uso.
 */
export function createKnowledgeServices(env: StorageEnv & EmbeddingsEnv): KnowledgeServices {
  return { storage: createDocumentStorage(env), embedder: createEmbedder(env) };
}
