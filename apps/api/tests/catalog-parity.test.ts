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
