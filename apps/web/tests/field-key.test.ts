import { ISSUE_TEMPLATE_FIELD_KEY_PATTERN } from "@issue-pilot/contracts";
import { describe, expect, it } from "vitest";
import { suggestFieldKey } from "../app/(console)/templates-de-tarefa/field-key";

describe("chave sugerida a partir do rótulo", () => {
  it("minúsculas, sem acentos, com _ entre as palavras", () => {
    expect(suggestFieldKey("Passos para reproduzir")).toBe("passos_para_reproduzir");
    expect(suggestFieldKey("  Critérios de aceite (QA) ")).toBe("criterios_de_aceite_qa");
    expect(suggestFieldKey("Regras de negócio")).toBe("regras_de_negocio");
  });

  it("sempre no formato aceito pela API", () => {
    const pattern = new RegExp(ISSUE_TEMPLATE_FIELD_KEY_PATTERN);
    for (const label of ["3 passos", "Ambiente", "É urgente?", "x".repeat(200), "a ".repeat(80)]) {
      const key = suggestFieldKey(label);
      expect(key, label).toMatch(pattern);
      expect(key.length, label).toBeLessThanOrEqual(60);
    }
    expect(suggestFieldKey("3 passos")).toBe("campo_3_passos");
  });

  it("rótulo sem letras nem números não sugere chave", () => {
    expect(suggestFieldKey("???")).toBe("");
    expect(suggestFieldKey("  ")).toBe("");
  });
});
