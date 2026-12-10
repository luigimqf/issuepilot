import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (templates da feature 004).

const pairs: ParityPair[] = [
  ["#/components/schemas/IssueType", contracts.issueTypeSchema, "output"],
  ["#/components/schemas/IssueTemplateField", contracts.issueTemplateFieldSchema, "output"],
  ["#/components/schemas/IssueTemplate", contracts.issueTemplateSchema, "output"],
  ["#/components/schemas/IssueTemplateInput", contracts.issueTemplateInputSchema, "input"],
  [ok("/issue-templates", "get"), contracts.issueTemplateListSchema, "output"],
  [body("/issue-templates", "post"), contracts.issueTemplateInputSchema, "input"],
  [ok("/issue-templates", "post", "201"), contracts.issueTemplateSchema, "output"],
  [body("/issue-templates/{templateId}", "put"), contracts.issueTemplateInputSchema, "input"],
  [ok("/issue-templates/{templateId}", "put"), contracts.issueTemplateSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (templates, feature 004)", () => {
  it.each(pairs)("%s", expectParity);
});

const field = (key: string, label: string, extra: Record<string, unknown> = {}) => ({
  key,
  label,
  required: true,
  ...extra,
});

const messages = (value: unknown): string[] => {
  const result = contracts.issueTemplateInputSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

describe("entrada do template de tarefa", () => {
  it("aceita um template válido, apara textos e transforma vazio em nulo", () => {
    const parsed = contracts.issueTemplateInputSchema.parse({
      issueType: "bug",
      fields: [field("passos", "  Passos para reproduzir ", { help: "  ", example: " 1. Abrir " })],
    });
    expect(parsed.projectId).toBeNull();
    expect(parsed.fields).toEqual([
      { key: "passos", label: "Passos para reproduzir", required: true, help: null, example: "1. Abrir" },
    ]);
  });

  it("sem campos (lista vazia ou ausente)", () => {
    expect(messages({ issueType: "bug", fields: [] })).toEqual(["Adicione ao menos um campo."]);
    expect(messages({ issueType: "bug" })).toEqual(["Adicione ao menos um campo."]);
  });

  it("chave repetida", () => {
    expect(
      messages({
        issueType: "bug",
        fields: [field("criterios_aceite", "Critérios de aceite"), field("criterios_aceite", "Outro")],
      }),
    ).toEqual(["Cada campo precisa de uma chave única."]);
  });

  it("rótulo repetido, sem diferenciar maiúsculas nem espaços nas pontas", () => {
    expect(
      messages({
        issueType: "bug",
        fields: [field("a", "Critérios de aceite"), field("b", "  critérios de ACEITE ")],
      }),
    ).toEqual(["Cada campo precisa de um rótulo único."]);
  });

  it("rótulo repetido, sem diferenciar acentos (a leitura das seções também não diferencia; feature 010)", () => {
    expect(
      messages({
        issueType: "bug",
        fields: [field("a", "Critérios de aceite"), field("b", "Criterios de aceite")],
      }),
    ).toEqual(["Cada campo precisa de um rótulo único."]);
  });

  it("o problema aponta o campo repetido", () => {
    const result = contracts.issueTemplateInputSchema.safeParse({
      issueType: "bug",
      fields: [field("a", "A"), field("b", "B"), field("a", "C")],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["fields", 2, "key"]);
  });

  it("chave, rótulo, tipo e limites inválidos", () => {
    const ok = (value: unknown) => contracts.issueTemplateInputSchema.safeParse(value).success;
    const one = (f: Record<string, unknown>) => ({ issueType: "bug", fields: [f] });
    expect(ok(one(field("Passos", "Passos")))).toBe(false);
    expect(ok(one(field("1passos", "Passos")))).toBe(false);
    expect(ok(one(field("p".repeat(61), "Passos")))).toBe(false);
    expect(ok(one(field("passos", "   ")))).toBe(false);
    expect(ok(one(field("passos", "x".repeat(121))))).toBe(false);
    expect(ok(one(field("passos", "Passos\npara reproduzir")))).toBe(false);
    expect(ok(one(field("passos", "Passos", { help: "x".repeat(501) })))).toBe(false);
    expect(ok(one(field("passos", "Passos", { example: "x".repeat(2001) })))).toBe(false);
    expect(ok({ issueType: "epic", fields: [field("passos", "Passos")] })).toBe(false);
    const many = Array.from({ length: 51 }, (_, i) => field(`campo_${i}`, `Campo ${i}`));
    expect(ok({ issueType: "bug", fields: many })).toBe(false);
    expect(ok({ issueType: "bug", fields: many.slice(0, 50) })).toBe(true);
  });

  it("projectId é uuid ou nulo", () => {
    const base = { issueType: "bug", fields: [field("passos", "Passos")] };
    expect(contracts.issueTemplateInputSchema.safeParse({ ...base, projectId: "x" }).success).toBe(false);
    expect(contracts.issueTemplateInputSchema.parse({ ...base, projectId: null }).projectId).toBeNull();
  });
});

describe("textos da spec (templates)", () => {
  it("mensagens", () => {
    const m = contracts.ISSUE_TEMPLATE_MESSAGES;
    expect(m.saved).toBe("Template salvo.");
    expect(m.noFields).toBe("Adicione ao menos um campo.");
    expect(m.duplicateKey).toBe("Cada campo precisa de uma chave única.");
    expect(m.duplicateLabel).toBe("Cada campo precisa de um rótulo único.");
    expect(m.duplicate("Bug")).toBe("Já existe um template para Bug neste escopo. Edite o existente.");
    expect(m.modelCopied).toBe("Modelo copiado. Cole na descrição da tarefa no Jira.");
  });

  it("tipos de tarefa e rótulos", () => {
    expect([...contracts.ISSUE_TYPES]).toEqual(["feature", "bug", "chore", "spike"]);
    expect(contracts.ISSUE_TYPE_LABELS.bug).toBe("Bug");
  });
});
