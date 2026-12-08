// Base de conhecimento (feature 006). Fonte: contracts/modelo-de-dados.md › KnowledgeDocument,
// KnowledgeDocumentVersion e KnowledgeChunk. `knowledge_documents` guarda o documento; cada arquivo enviado é
// uma `knowledge_document_versions`; os trechos com embedding ficam em `knowledge_chunks`.
// RLS, policies, grants e a função da varredura ficam na parte manual de migrations/0009_knowledge.sql.
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { tenants, users } from "./identity.js";
import { scopeTypeEnum } from "./rules.js";

export const knowledgeDocTypeEnum = pgEnum("knowledge_doc_type", [
  "compliance",
  "business_rules",
  "architecture",
  "code_guide",
  "glossary",
  "adr",
  "api_docs",
]);
export const ingestionStatusEnum = pgEnum("ingestion_status", [
  "pending",
  "processing",
  "indexed",
  "failed",
]);

/** Dimensões do embedding (Voyage AI `voyage-3.5`, ADR-0007). */
export const EMBEDDING_DIMENSIONS = 1024;

export const knowledgeDocuments = pgTable(
  "knowledge_documents",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    title: text("title").notNull(),
    docType: knowledgeDocTypeEnum("doc_type").notNull(),
    scopeType: scopeTypeEnum("scope_type").notNull(),
    /**
     * `projects.id` ou `repositories.id`; nulo no escopo `tenant`. Sem FK, como em `rules`: o repositório é
     * apagado no desvínculo e o documento (arquivado) fica.
     */
    scopeId: uuid("scope_id"),
    /** Última versão enviada. Começa em 1; sobe no `UPDATE` que precede a inserção da versão. */
    currentVersion: integer("current_version").notNull().default(1),
    /** Versão `indexed` mais recente: é a que a busca usa. */
    indexedVersion: integer("indexed_version"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("knowledge_documents_tenant_id_id_key").on(t.tenantId, t.id),
    check(
      "knowledge_documents_scope_check",
      sql`(${t.scopeType} = 'tenant') = (${t.scopeId} is null)`,
    ),
    index("knowledge_documents_tenant_id_scope_idx").on(t.tenantId, t.scopeType, t.scopeId),
  ],
);

export const knowledgeDocumentVersions = pgTable(
  "knowledge_document_versions",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    documentId: uuid("document_id").notNull(),
    version: integer("version").notNull(),
    /** `tenants/{tenantId}/knowledge/{documentId}/{version}`. */
    storageKey: text("storage_key").notNull(),
    /** Nome original do arquivo enviado. */
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    ingestionStatus: ingestionStatusEnum("ingestion_status").notNull().default("pending"),
    /** Motivo exibido quando a versão fica `failed`. */
    ingestionError: text("ingestion_error"),
    /** Quantas vezes o worker assumiu a versão; acima do teto do domínio ela fica `failed` (migração 0011). */
    ingestionAttempts: integer("ingestion_attempts").notNull().default(0),
    /** Quando o job de sugestão de regras terminou para a versão, com ou sem regras. */
    rulesSuggestedAt: timestamp("rules_suggested_at", { withTimezone: true }),
    uploadedBy: uuid("uploaded_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("knowledge_document_versions_tenant_id_id_key").on(t.tenantId, t.id),
    unique("knowledge_document_versions_document_version_key").on(
      t.tenantId,
      t.documentId,
      t.version,
    ),
    foreignKey({
      name: "knowledge_document_versions_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [knowledgeDocuments.tenantId, knowledgeDocuments.id],
    }),
    foreignKey({
      name: "knowledge_document_versions_uploaded_by_fk",
      columns: [t.tenantId, t.uploadedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index("knowledge_document_versions_tenant_id_document_idx").on(t.tenantId, t.documentId),
  ],
);

export const knowledgeChunks = pgTable(
  "knowledge_chunks",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    documentVersionId: uuid("document_version_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    /** Título da seção de onde o trecho veio. */
    heading: text("heading"),
    /** Gravado já sem segredos (o marcador da varredura no lugar). */
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    /** Escopo e tipo copiados do documento, para o filtro da busca. */
    scopeType: scopeTypeEnum("scope_type").notNull(),
    scopeId: uuid("scope_id"),
    docType: knowledgeDocTypeEnum("doc_type").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("knowledge_chunks_version_ordinal_key").on(t.tenantId, t.documentVersionId, t.ordinal),
    foreignKey({
      name: "knowledge_chunks_document_version_fk",
      columns: [t.tenantId, t.documentVersionId],
      foreignColumns: [knowledgeDocumentVersions.tenantId, knowledgeDocumentVersions.id],
    }),
    index("knowledge_chunks_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
    index("knowledge_chunks_tenant_id_scope_idx").on(t.tenantId, t.scopeType, t.scopeId),
  ],
);
