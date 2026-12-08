// Eventos de domínio da base de conhecimento (contracts/modelo-de-dados.md › DomainEvent; spec 006).
import type { ScopeType } from "../rules/rule.js";
import type { KnowledgeDocType } from "./document.js";

export type KnowledgeEventType =
  | "knowledge.document_uploaded"
  | "knowledge.document_indexed"
  | "knowledge.document_ingestion_failed"
  | "knowledge.document_archived";

/**
 * Payload dos eventos de conhecimento: ids, tipo, escopo, versão, tamanho e formato. Nunca o título, o nome
 * do arquivo nem o conteúdo (dados do tenant não vão para o evento). `extra` leva dados do evento (número de
 * trechos, motivo). Sem versão no arquivamento, que vale para o documento inteiro.
 */
export function knowledgeEventPayload(
  document: {
    id: string;
    docType: KnowledgeDocType;
    scopeType: ScopeType;
    scopeId: string | null;
  },
  version: { id: string; version: number; mimeType: string; sizeBytes: number } | null,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    documentId: document.id,
    ...(version
      ? {
          documentVersionId: version.id,
          version: version.version,
          mimeType: version.mimeType,
          sizeBytes: version.sizeBytes,
        }
      : {}),
    docType: document.docType,
    scopeType: document.scopeType,
    scopeId: document.scopeId,
    ...extra,
  };
}
