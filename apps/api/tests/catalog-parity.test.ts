// O domínio (packages/domain) e o contrato (packages/contracts) mantêm o mesmo catálogo de permissões e papéis.
import * as contracts from "@issue-pilot/contracts";
import * as domain from "@issue-pilot/domain";
import { describe, expect, it } from "vitest";

describe("catálogo de identidade: domínio = contrato", () => {
  it("permissões", () => {
    expect([...domain.PERMISSIONS]).toEqual([...contracts.PERMISSIONS]);
  });

  it("papéis", () => {
    expect([...domain.ROLE_KEYS]).toEqual([...contracts.ROLE_KEYS]);
  });
});

describe("catálogo de templates de tarefa: domínio = contrato (feature 004)", () => {
  it("tipos de tarefa e nomes de exibição", () => {
    expect([...domain.ISSUE_TYPES]).toEqual([...contracts.ISSUE_TYPES]);
    expect(domain.ISSUE_TYPE_LABELS).toEqual(contracts.ISSUE_TYPE_LABELS);
  });
});
