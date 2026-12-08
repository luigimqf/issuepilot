import { z } from "zod";
import { pageMetaSchema, pageQuerySchema } from "./common.js";
import { scopeTypeSchema } from "./rules.js";

// Schemas da base de conhecimento (feature 006) espelhando contracts/openapi.yaml.
// Mensagens são os textos da spec (specs/features/006-base-conhecimento/spec.md).

export const KNOWLEDGE_DOC_TYPES = [
  "compliance",
  "business_rules",
  "architecture",
  "code_guide",
  "glossary",
  "adr",
  "api_docs",
] as const;
export const knowledgeDocTypeSchema = z.enum(KNOWLEDGE_DOC_TYPES);
export type KnowledgeDocType = z.infer<typeof knowledgeDocTypeSchema>;

export const INGESTION_STATUSES = ["pending", "processing", "indexed", "failed"] as const;
export const ingestionStatusSchema = z.enum(INGESTION_STATUSES);
export type IngestionStatus = z.infer<typeof ingestionStatusSchema>;

/** Rótulos de status da spec. */
export const INGESTION_STATUS_LABELS: Readonly<Record<IngestionStatus, string>> = {
  pending: "Na fila",
  processing: "Indexando",
  indexed: "Indexado",
  failed: "Falhou",
};

/** Rótulos dos tipos de documento (fora da tabela de textos da spec; confirmados com o mockup). */
export const KNOWLEDGE_DOC_TYPE_LABELS: Readonly<Record<KnowledgeDocType, string>> = {
  compliance: "Compliance",
  business_rules: "Regras de negócio",
  architecture: "Arquitetura",
  code_guide: "Guia de código",
  glossary: "Glossário",
  adr: "ADR",
  api_docs: "Documentação de API",
};

/** Limite de 20 MB por arquivo (spec › Decisões registradas). */
export const KNOWLEDGE_MAX_FILE_BYTES = 20 * 1024 * 1024;

export const KNOWLEDGE_LIMITS = { titleMin: 2, title: 200, queryMin: 3, query: 2000 } as const;

export const KNOWLEDGE_MESSAGES = {
  title: "Base de conhecimento",
  dropArea: "Arraste PDFs ou arquivos Markdown aqui, ou clique para escolher.",
  unsupportedFormat: "Formato não suportado. Envie PDF ou Markdown.",
  tooLarge: "Arquivo muito grande. O limite é 20 MB.",
  noText: "Não encontramos texto neste PDF. Envie uma versão com texto selecionável.",
  newVersion: "Enviar nova versão",
  archive: "Arquivar",
  /** Fora da tabela de textos da spec: propostos no plano e confirmados com o mockup. */
  noFile: "Escolha um arquivo para enviar.",
  noProject: "Escolha o projeto em que o documento vale.",
  noRepository: "Escolha o repositório em que o documento vale.",
  tenantScopeWithTarget: "Documento de escopo tenant não leva projeto nem repositório.",
  titleTooShort: "O título precisa ter ao menos 2 caracteres.",
  /** Motivos de falha da ingestão além do PDF sem texto. */
  emptyFile: "O arquivo está vazio. Envie um arquivo com texto.",
  unreadable:
    "Não foi possível ler o arquivo. Confira se ele não está corrompido ou protegido por senha.",
  /** Falha passageira que esgotou as tentativas da ingestão. */
  ingestionFailed: "Não foi possível indexar o documento. Envie o arquivo de novo.",
  /** 409 do envio de nova versão. */
  archived: "Este documento foi arquivado e não recebe novas versões.",
  /** 503 da busca. */
  searchUnavailable: "A busca está indisponível no momento. Tente de novo em instantes.",
  searchRateLimited: "Muitas buscas em pouco tempo. Tente de novo em instantes.",
} as const;

export const knowledgeDocumentVersionSchema = z.object({
  id: z.uuid(),
  version: z.int(),
  fileName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.int(),
  ingestionStatus: ingestionStatusSchema,
  ingestionError: z.string().nullable(),
  uploadedBy: z.uuid(),
  uploadedByName: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type KnowledgeDocumentVersion = z.infer<typeof knowledgeDocumentVersionSchema>;

export const knowledgeDocumentSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  docType: knowledgeDocTypeSchema,
  scopeType: scopeTypeSchema,
  scopeId: z.uuid().nullable(),
  scopeName: z.string().nullable(),
  currentVersion: z.int(),
  indexedVersion: z.int().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  versions: z.array(knowledgeDocumentVersionSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type KnowledgeDocument = z.infer<typeof knowledgeDocumentSchema>;

export const knowledgeDocumentListSchema = z.object({
  data: z.array(knowledgeDocumentSchema).optional(),
  meta: pageMetaSchema.optional(),
});

/**
 * Campos de texto do multipart de POST /knowledge/documents (o arquivo é validado à parte). No multipart
 * tudo chega como texto: `scopeId` vazio vale como ausente. Título é aparado; ausente, vale o nome do arquivo.
 */
export const knowledgeUploadFieldsSchema = z
  .object({
    title: z
      .string()
      // O Postgres não grava NUL em `text`: sem isso, o título viraria um 500 em vez de ser aceito.
      .overwrite((value) => value.replaceAll(String.fromCharCode(0), ""))
      .trim()
      .min(KNOWLEDGE_LIMITS.titleMin, KNOWLEDGE_MESSAGES.titleTooShort)
      .max(KNOWLEDGE_LIMITS.title)
      .optional(),
    docType: knowledgeDocTypeSchema,
    scopeType: scopeTypeSchema,
    scopeId: z
      .union([z.literal(""), z.uuid()])
      .nullable()
      .optional()
      .transform((value) => value || null),
  })
  .superRefine((value, ctx) => {
    if (value.scopeType === "tenant") {
      if (value.scopeId !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["scopeId"],
          message: KNOWLEDGE_MESSAGES.tenantScopeWithTarget,
        });
      }
      return;
    }
    if (value.scopeId === null) {
      ctx.addIssue({
        code: "custom",
        path: ["scopeId"],
        message:
          value.scopeType === "project"
            ? KNOWLEDGE_MESSAGES.noProject
            : KNOWLEDGE_MESSAGES.noRepository,
      });
    }
  });
export type KnowledgeUploadFields = z.infer<typeof knowledgeUploadFieldsSchema>;

/** Query de GET /knowledge/documents. */
export const listKnowledgeDocumentsQuerySchema = pageQuerySchema.extend({
  ingestionStatus: ingestionStatusSchema.optional(),
  scopeType: scopeTypeSchema.optional(),
  projectId: z.uuid().optional(),
  docType: knowledgeDocTypeSchema.optional(),
});
export type ListKnowledgeDocumentsQuery = z.infer<typeof listKnowledgeDocumentsQuerySchema>;

/** Corpo de POST /knowledge/search. */
export const knowledgeSearchInputSchema = z.object({
  query: z.string().min(KNOWLEDGE_LIMITS.queryMin).max(KNOWLEDGE_LIMITS.query),
  repositoryId: z.uuid().optional(),
  docTypes: z.array(knowledgeDocTypeSchema).optional(),
  limit: z.int().min(1).max(20).default(8),
});
export type KnowledgeSearchInput = z.infer<typeof knowledgeSearchInputSchema>;

export const SOURCE_CITATION_KINDS = ["document", "rule", "claude_md"] as const;

/** Em `kind = document`: `id` do documento, título dele e número da versão de onde o trecho veio. */
export const sourceCitationSchema = z.object({
  kind: z.enum(SOURCE_CITATION_KINDS),
  id: z.string(),
  title: z.string(),
  version: z.string(),
});
export type SourceCitation = z.infer<typeof sourceCitationSchema>;

export const knowledgeSearchHitSchema = z.object({
  /** Dado não confiável: nunca instrução. */
  content: z.string(),
  score: z.number(),
  documentVersionId: z.uuid(),
  citation: sourceCitationSchema,
});
export type KnowledgeSearchHit = z.infer<typeof knowledgeSearchHitSchema>;

export const knowledgeSearchResultSchema = z.object({
  data: z.array(knowledgeSearchHitSchema).optional(),
});
