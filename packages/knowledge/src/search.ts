// Busca por similaridade (feature 006; `POST /knowledge/search`, MCP `search_knowledge`). Roda na API
// (ADR-0009): gera o embedding da consulta e consulta os trechos numa transação do tenant.
import { redactSecrets, type Embedder } from "@issue-pilot/ai/embeddings";
import {
  knowledgeRepo,
  type DbClient,
  type KnowledgeChunkHit,
  type KnowledgeDocTypeValue,
  type KnowledgeSearchScope,
} from "@issue-pilot/db";
import { recordEmbeddingUsage } from "./ingestion.js";

export interface SearchDeps {
  db: DbClient;
  embedder: Embedder;
}

export interface SearchKnowledgeInput {
  tenantId: string;
  query: string;
  /** Escopos aplicáveis (`searchScopesFor` de `@issue-pilot/domain`), já conferidos contra o acesso do usuário. */
  scopes: readonly KnowledgeSearchScope[];
  docTypes?: readonly KnowledgeDocTypeValue[];
  limit: number;
}

/**
 * Trechos mais próximos da consulta, com documento e versão para a citação. A consulta passa pela varredura
 * de segredos antes de ir ao fornecedor, e o consumo do embedding é gravado em `ai_usage_records`.
 * Com o fornecedor fora, sobe `EmbeddingsUnavailableError` (a API responde 503).
 */
export async function searchKnowledge(
  deps: SearchDeps,
  input: SearchKnowledgeInput,
): Promise<KnowledgeChunkHit[]> {
  const query = redactSecrets(input.query).text;
  // Fora da transação: a chamada externa não segura uma conexão do banco.
  const { embeddings, usages } = await deps.embedder.embed([query], "query");
  await recordEmbeddingUsage(deps.db, input.tenantId, usages);
  return deps.db.withTenant(input.tenantId, (tx) =>
    knowledgeRepo.searchChunks(tx, {
      embedding: embeddings[0]!,
      scopes: input.scopes,
      docTypes: input.docTypes,
      limit: input.limit,
    }),
  );
}
