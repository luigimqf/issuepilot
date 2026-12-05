// A lista de estados da pipeline existe em dois pacotes que não dependem um do outro: `packages/contracts`
// (schemas da API) e `packages/domain` (máquina de estados e mapeamento). As duas precisam ser iguais, na
// mesma ordem (a tela do mapeamento segue a ordem da pipeline).
import { ISSUE_STATES as CONTRACT_STATES } from "@issue-pilot/contracts";
import { ISSUE_STATES as DOMAIN_STATES } from "@issue-pilot/domain";
import { describe, expect, it } from "vitest";

describe("ISSUE_STATES", () => {
  it("contracts e domain têm os mesmos estados, na mesma ordem", () => {
    expect([...CONTRACT_STATES]).toEqual([...DOMAIN_STATES]);
    expect(CONTRACT_STATES).toHaveLength(12);
  });
});
