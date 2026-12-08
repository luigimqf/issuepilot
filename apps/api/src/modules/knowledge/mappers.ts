// Linhas do banco → corpo do contrato (KnowledgeDocument, KnowledgeSearchHit).
import type { KnowledgeDocument, KnowledgeSearchHit } from "@issue-pilot/contracts";
import type { KnowledgeChunkHit, KnowledgeDocumentView } from "@issue-pilot/db";

export function toKnowledgeDocument(row: KnowledgeDocumentView): KnowledgeDocument {
  return {
    id: row.id,
    title: row.title,
    docType: row.docType,
    scopeType: row.scopeType,
    scopeId: row.scopeId,
    scopeName: row.scopeName,
    currentVersion: row.currentVersion,
    indexedVersion: row.indexedVersion,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    versions: row.versions.map((version) => ({
      id: version.id,
      version: version.version,
      fileName: version.fileName,
      mimeType: version.mimeType,
      sizeBytes: version.sizeBytes,
      ingestionStatus: version.ingestionStatus,
      ingestionError: version.ingestionError,
      uploadedBy: version.uploadedBy,
      uploadedByName: version.uploadedByName,
      createdAt: version.createdAt.toISOString(),
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toSearchHit(hit: KnowledgeChunkHit): KnowledgeSearchHit {
  return {
    content: hit.content,
    score: hit.score,
    documentVersionId: hit.documentVersionId,
    citation: {
      kind: "document",
      id: hit.documentId,
      title: hit.title,
      version: String(hit.version),
    },
  };
}
