import { describe, expect, it } from "vitest";
import {
  DomainError,
  INGESTION_STATUS_LABELS,
  INGESTION_STATUSES,
  KNOWLEDGE_DOC_TYPE_LABELS,
  KNOWLEDGE_DOC_TYPES,
  knowledgeEventPayload,
  nextIngestionStatus,
  RULE_SUGGESTION_DOC_TYPES,
  suggestsRules,
  type IngestionOutcome,
  type IngestionStatus,
} from "../src/index.js";

describe("catálogos da base de conhecimento", () => {
  it("tipos de documento e status do contrato", () => {
    expect(KNOWLEDGE_DOC_TYPES).toEqual([
      "compliance",
      "business_rules",
      "architecture",
      "code_guide",
      "glossary",
      "adr",
      "api_docs",
    ]);
    expect(INGESTION_STATUSES).toEqual(["pending", "processing", "indexed", "failed"]);
  });

  it("rótulos de status da spec e um rótulo por tipo", () => {
    expect(INGESTION_STATUS_LABELS).toEqual({
      pending: "Na fila",
      processing: "Indexando",
      indexed: "Indexado",
      failed: "Falhou",
    });
    expect(Object.keys(KNOWLEDGE_DOC_TYPE_LABELS).sort()).toEqual([...KNOWLEDGE_DOC_TYPES].sort());
  });

  it("só quatro tipos geram sugestão de regras (spec, Q7 do PRD)", () => {
    expect(RULE_SUGGESTION_DOC_TYPES).toEqual([
      "compliance",
      "business_rules",
      "architecture",
      "code_guide",
    ]);
    expect(suggestsRules("compliance")).toBe(true);
    expect(suggestsRules("glossary")).toBe(false);
    expect(suggestsRules("adr")).toBe(false);
    expect(suggestsRules("api_docs")).toBe(false);
  });
});

describe("nextIngestionStatus (ciclo do glossário)", () => {
  const valid: Array<[IngestionStatus, IngestionOutcome, IngestionStatus]> = [
    ["pending", "start", "processing"],
    ["processing", "succeed", "indexed"],
    ["processing", "fail", "failed"],
  ];

  it.each(valid)("%s + %s → %s", (status, outcome, next) => {
    expect(nextIngestionStatus(status, outcome)).toBe(next);
  });

  const outcomes: IngestionOutcome[] = ["start", "succeed", "fail"];
  const invalid = INGESTION_STATUSES.flatMap((status) =>
    outcomes
      .filter((outcome) => !valid.some(([s, o]) => s === status && o === outcome))
      .map((outcome) => [status, outcome] as const),
  );

  it("as outras nove combinações são recusadas", () => {
    expect(invalid).toHaveLength(9);
  });

  it.each(invalid)("%s + %s é transição inválida", (status, outcome) => {
    expect(() => nextIngestionStatus(status, outcome)).toThrow(DomainError);
  });
});

describe("knowledgeEventPayload", () => {
  const document = {
    id: "doc-1",
    docType: "compliance" as const,
    scopeType: "project" as const,
    scopeId: "project-1",
  };
  const version = {
    id: "version-1",
    version: 2,
    mimeType: "application/pdf",
    sizeBytes: 1450,
  };

  it("leva ids, tipo, escopo, versão, tamanho e formato", () => {
    expect(knowledgeEventPayload(document, version, { chunks: 4 })).toEqual({
      documentId: "doc-1",
      documentVersionId: "version-1",
      version: 2,
      docType: "compliance",
      scopeType: "project",
      scopeId: "project-1",
      mimeType: "application/pdf",
      sizeBytes: 1450,
      chunks: 4,
    });
  });

  it("nunca leva título, nome de arquivo nem conteúdo, mesmo se vierem no objeto", () => {
    const payload = knowledgeEventPayload(
      { ...document, title: "politica-lgpd.pdf" } as typeof document,
      { ...version, fileName: "politica-lgpd.pdf", content: "CPF" } as typeof version,
    );
    expect(Object.keys(payload).sort()).toEqual([
      "docType",
      "documentId",
      "documentVersionId",
      "mimeType",
      "scopeId",
      "scopeType",
      "sizeBytes",
      "version",
    ]);
  });

  it("sem versão (arquivamento), só os dados do documento", () => {
    expect(knowledgeEventPayload(document, null, { reason: "repository_unlinked" })).toEqual({
      documentId: "doc-1",
      docType: "compliance",
      scopeType: "project",
      scopeId: "project-1",
      reason: "repository_unlinked",
    });
  });
});
