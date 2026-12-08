// Base de conhecimento: catálogos e motivos de falha da ingestão (RF-010; spec 006). Sem I/O, sem fornecedor.
// O ciclo da versão (`pending → processing → indexed | failed`, com a volta a `pending` na falha passageira)
// é gravado por atualizações condicionais em `packages/db` (`repositories/knowledge.ts`), que não depende do domínio.
// `knowledge_documents` guarda o documento; cada arquivo enviado é uma `knowledge_document_versions`.
export const KNOWLEDGE_DOC_TYPES = [
  "compliance",
  "business_rules",
  "architecture",
  "code_guide",
  "glossary",
  "adr",
  "api_docs",
] as const;
export type KnowledgeDocType = (typeof KNOWLEDGE_DOC_TYPES)[number];

/** Rótulos dos tipos de documento nos textos da interface. */
export const KNOWLEDGE_DOC_TYPE_LABELS: Readonly<Record<KnowledgeDocType, string>> = {
  compliance: "Compliance",
  business_rules: "Regras de negócio",
  architecture: "Arquitetura",
  code_guide: "Guia de código",
  glossary: "Glossário",
  adr: "ADR",
  api_docs: "Documentação de API",
};

export const INGESTION_STATUSES = ["pending", "processing", "indexed", "failed"] as const;
export type IngestionStatus = (typeof INGESTION_STATUSES)[number];

/** Rótulos de status da spec. */
export const INGESTION_STATUS_LABELS: Readonly<Record<IngestionStatus, string>> = {
  pending: "Na fila",
  processing: "Indexando",
  indexed: "Indexado",
  failed: "Falhou",
};

/** Tipos de documento de que a IA sugere regras depois da indexação (spec 006 › Decisões registradas). */
export const RULE_SUGGESTION_DOC_TYPES = [
  "compliance",
  "business_rules",
  "architecture",
  "code_guide",
] as const satisfies readonly KnowledgeDocType[];

export function suggestsRules(docType: KnowledgeDocType): boolean {
  return (RULE_SUGGESTION_DOC_TYPES as readonly KnowledgeDocType[]).includes(docType);
}

/** Teto de regras sugeridas por versão de documento (spec 006, Q6). */
export const RULE_SUGGESTIONS_PER_VERSION = 10;

/**
 * Motivo exibido quando a ingestão falha (`ingestion_error`). Só `noText` está na tabela de textos da spec;
 * os outros foram propostos no plano e confirmados com o mockup.
 */
export const INGESTION_ERROR_MESSAGES = {
  /** PDF sem texto extraível (escaneado); não há OCR no MVP. */
  noText: "Não encontramos texto neste PDF. Envie uma versão com texto selecionável.",
  /** Markdown vazio. */
  emptyFile: "O arquivo está vazio. Envie um arquivo com texto.",
  /** Arquivo corrompido ou protegido por senha. */
  unreadable:
    "Não foi possível ler o arquivo. Confira se ele não está corrompido ou protegido por senha.",
  /** Falha passageira (storage ou embeddings) que esgotou as tentativas. */
  failed: "Não foi possível indexar o documento. Envie o arquivo de novo.",
} as const;
