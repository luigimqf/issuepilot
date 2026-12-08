import { describe, expect, it } from "vitest";
import { type JsonSchema, loadOpenApi, resolvePointer } from "../scripts/openapi.js";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (base de conhecimento, feature 006).

const pairs: ParityPair[] = [
  ["#/components/schemas/KnowledgeDocType", contracts.knowledgeDocTypeSchema, "output"],
  ["#/components/schemas/IngestionStatus", contracts.ingestionStatusSchema, "output"],
  ["#/components/schemas/KnowledgeDocumentVersion", contracts.knowledgeDocumentVersionSchema, "output"],
  ["#/components/schemas/KnowledgeDocument", contracts.knowledgeDocumentSchema, "output"],
  ["#/components/schemas/SourceCitation", contracts.sourceCitationSchema, "output"],
  ["#/components/schemas/KnowledgeSearchHit", contracts.knowledgeSearchHitSchema, "output"],
  [ok("/knowledge/documents", "get"), contracts.knowledgeDocumentListSchema, "output"],
  [ok("/knowledge/documents", "post", "202"), contracts.knowledgeDocumentSchema, "output"],
  [ok("/knowledge/documents/{documentId}", "get"), contracts.knowledgeDocumentSchema, "output"],
  [
    ok("/knowledge/documents/{documentId}/versions", "post", "202"),
    contracts.knowledgeDocumentSchema,
    "output",
  ],
  [body("/knowledge/search", "post"), contracts.knowledgeSearchInputSchema, "input"],
  [ok("/knowledge/search", "post"), contracts.knowledgeSearchResultSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (base de conhecimento, feature 006)", () => {
  it.each(pairs)("%s", expectParity);

  it("campos de texto do envio são os do multipart, sem o arquivo", () => {
    const upload = resolvePointer(loadOpenApi(), "#/components/schemas/KnowledgeUploadInput") as JsonSchema;
    const fields = Object.keys(upload.properties ?? {}).filter((key) => key !== "file");
    expect(Object.keys(contracts.knowledgeUploadFieldsSchema.shape).sort()).toEqual(fields.sort());
    expect([...(upload.required ?? [])].sort()).toEqual(["docType", "file", "scopeType"]);
    expect(upload.properties?.title?.minLength).toBe(contracts.KNOWLEDGE_LIMITS.titleMin);
    expect(upload.properties?.title?.maxLength).toBe(contracts.KNOWLEDGE_LIMITS.title);
  });

  it("a listagem aceita os parâmetros do contrato", () => {
    const operation = resolvePointer(loadOpenApi(), "#/paths/~1knowledge~1documents/get") as {
      parameters: Array<{ name?: string; $ref?: string }>;
    };
    const names = operation.parameters.map((p) => p.name).filter(Boolean);
    expect(names.sort()).toEqual(["docType", "ingestionStatus", "projectId", "scopeType"]);
    const parsed = contracts.listKnowledgeDocumentsQuerySchema.parse({});
    expect(parsed).toMatchObject({ page: 1, pageSize: 20 });
  });
});

const PROJECT_ID = "0193a1b2-0000-7000-8000-000000000001";

const fields = (extra: Record<string, unknown> = {}) => ({
  docType: "compliance",
  scopeType: "tenant",
  ...extra,
});
const accepts = (value: unknown) => contracts.knowledgeUploadFieldsSchema.safeParse(value).success;
const messages = (value: unknown): string[] => {
  const result = contracts.knowledgeUploadFieldsSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

describe("campos do envio", () => {
  it("escopo de tenant: sem título e sem scopeId (ausente ou vazio, como chega no multipart)", () => {
    expect(contracts.knowledgeUploadFieldsSchema.parse(fields())).toEqual({
      docType: "compliance",
      scopeType: "tenant",
      scopeId: null,
    });
    expect(contracts.knowledgeUploadFieldsSchema.parse(fields({ scopeId: "" })).scopeId).toBeNull();
  });

  it("título é aparado e tem limites", () => {
    const parsed = contracts.knowledgeUploadFieldsSchema.parse(fields({ title: "  Política LGPD " }));
    expect(parsed.title).toBe("Política LGPD");
    expect(accepts(fields({ title: "a" }))).toBe(false);
    expect(accepts(fields({ title: " a " }))).toBe(false);
    expect(accepts(fields({ title: "ab" }))).toBe(true);
    expect(accepts(fields({ title: "x".repeat(200) }))).toBe(true);
    expect(accepts(fields({ title: "x".repeat(201) }))).toBe(false);
  });

  it("escopo de projeto ou repositório exige scopeId", () => {
    expect(messages(fields({ scopeType: "project" }))).toEqual([
      contracts.KNOWLEDGE_MESSAGES.noProject,
    ]);
    expect(messages(fields({ scopeType: "repository", scopeId: "" }))).toEqual([
      contracts.KNOWLEDGE_MESSAGES.noRepository,
    ]);
    expect(accepts(fields({ scopeType: "project", scopeId: PROJECT_ID }))).toBe(true);
    expect(accepts(fields({ scopeType: "repository", scopeId: PROJECT_ID }))).toBe(true);
    expect(accepts(fields({ scopeType: "project", scopeId: "x" }))).toBe(false);
  });

  it("escopo de tenant não aceita scopeId", () => {
    expect(accepts(fields({ scopeType: "tenant", scopeId: PROJECT_ID }))).toBe(false);
  });

  it("tipo e escopo são dos catálogos", () => {
    expect(accepts(fields({ docType: "manual" }))).toBe(false);
    expect(accepts(fields({ scopeType: "team" }))).toBe(false);
    const { docType: _docType, ...withoutType } = fields();
    expect(accepts(withoutType)).toBe(false);
  });
});

describe("busca", () => {
  const search = (value: unknown) => contracts.knowledgeSearchInputSchema.safeParse(value);

  it("limites da consulta e padrão do limite", () => {
    expect(search({ query: "ab" }).success).toBe(false);
    expect(search({ query: "abc" }).success).toBe(true);
    expect(search({ query: "x".repeat(2000) }).success).toBe(true);
    expect(search({ query: "x".repeat(2001) }).success).toBe(false);
    expect(contracts.knowledgeSearchInputSchema.parse({ query: "posso logar CPF?" }).limit).toBe(8);
  });

  it("limit entre 1 e 20; repositório e tipos válidos", () => {
    expect(search({ query: "abc", limit: 0 }).success).toBe(false);
    expect(search({ query: "abc", limit: 21 }).success).toBe(false);
    expect(search({ query: "abc", limit: 20 }).success).toBe(true);
    expect(search({ query: "abc", repositoryId: "x" }).success).toBe(false);
    expect(search({ query: "abc", repositoryId: PROJECT_ID, docTypes: ["compliance"] }).success).toBe(true);
    expect(search({ query: "abc", docTypes: ["manual"] }).success).toBe(false);
  });
});

describe("textos da spec (base de conhecimento)", () => {
  it("status da ingestão", () => {
    expect(contracts.INGESTION_STATUS_LABELS).toEqual({
      pending: "Na fila",
      processing: "Indexando",
      indexed: "Indexado",
      failed: "Falhou",
    });
  });

  it("mensagens", () => {
    const m = contracts.KNOWLEDGE_MESSAGES;
    expect(m.title).toBe("Base de conhecimento");
    expect(m.dropArea).toBe("Arraste PDFs ou arquivos Markdown aqui, ou clique para escolher.");
    expect(m.unsupportedFormat).toBe("Formato não suportado. Envie PDF ou Markdown.");
    expect(m.tooLarge).toBe("Arquivo muito grande. O limite é 20 MB.");
    expect(m.noText).toBe(
      "Não encontramos texto neste PDF. Envie uma versão com texto selecionável.",
    );
    expect(m.newVersion).toBe("Enviar nova versão");
    expect(m.archive).toBe("Arquivar");
  });

  it("limite de 20 MB e todos os tipos com rótulo", () => {
    expect(contracts.KNOWLEDGE_MAX_FILE_BYTES).toBe(20 * 1024 * 1024);
    expect(Object.keys(contracts.KNOWLEDGE_DOC_TYPE_LABELS).sort()).toEqual(
      [...contracts.KNOWLEDGE_DOC_TYPES].sort(),
    );
  });
});

describe("origem da regra sugerida (feature 006)", () => {
  it("Rule.sourceDocument", () => {
    const schema = contracts.ruleSchema.shape.sourceDocument;
    expect(schema.safeParse(null).success).toBe(true);
    expect(schema.safeParse(undefined).success).toBe(true);
    expect(schema.safeParse({ documentId: PROJECT_ID, title: "politica-lgpd.pdf", version: 1 }).success).toBe(
      true,
    );
    expect(schema.safeParse({ documentId: PROJECT_ID, title: "politica-lgpd.pdf" }).success).toBe(false);
  });
});
