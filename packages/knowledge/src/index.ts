// Extração, chunking, embeddings e busca da base de conhecimento (feature 006).
export {
  CHARS_PER_TOKEN,
  CHUNK_MAX_CHARS,
  CHUNK_OVERLAP_CHARS,
  CHUNK_TARGET_CHARS,
  chunkDocument,
  type DocumentChunk,
} from "./chunking.js";
export {
  extractText,
  NoTextError,
  UnreadableFileError,
  type ExtractedDocument,
} from "./extraction.js";
export {
  assertFileSize,
  detectFileKind,
  FileTooLargeError,
  KNOWLEDGE_MAX_FILE_BYTES,
  type KnowledgeMimeType,
} from "./file-kind.js";
export {
  createDocumentStorage,
  DEFAULT_STORAGE_FAKE_DIR,
  type StorageEnv,
} from "./storage/factory.js";
export { FileSystemDocumentStorage } from "./storage/file-system.js";
export {
  createS3Client,
  S3DocumentStorage,
  type S3Client,
  type S3StorageEnv,
} from "./storage/s3.js";
export { StorageUnavailableError, type DocumentStorage } from "./storage/storage.js";
export { createKnowledgeServices, type KnowledgeServices } from "./factory.js";
export {
  ingestDocumentVersion,
  recordEmbeddingUsage,
  type IngestionDeps,
  type IngestionFailureReason,
  type IngestionResult,
} from "./ingestion.js";
export { searchKnowledge, type SearchDeps, type SearchKnowledgeInput } from "./search.js";
// O que a API usa dos embeddings, sem importar `@issue-pilot/ai` (ADR-0009).
export {
  EmbeddingsUnavailableError,
  FakeEmbedder,
  type Embedder,
} from "@issue-pilot/ai/embeddings";
