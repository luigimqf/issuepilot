import { BASE_ROLES, type RoleKey } from "@issue-pilot/domain";
import { describe, expect, it } from "vitest";
import { menuFor, primaryRoleLabel } from "../lib/menu";

describe("menu por permissão", () => {
  it("Tenant Admin vê Usuários e papéis", () => {
    const items = menuFor([{ permission: "users.manage", projectId: null }]);
    expect(items.map((i) => i.label)).toEqual(["Início", "Usuários e papéis"]);
  });

  it("Tech Lead não vê Usuários e papéis", () => {
    const items = menuFor([
      { permission: "rules.manage", projectId: null },
      { permission: "pipeline.execute", projectId: null },
    ]);
    expect(items.map((i) => i.label)).toEqual(["Início"]);
  });

  it("Tenant Admin vê Integrações e Mapeamento de status; PO só o Mapeamento", () => {
    const labelsFor = (role: RoleKey) =>
      menuFor(
        BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId: null })),
      ).map((i) => i.label);
    expect(labelsFor("tenant_admin")).toEqual([
      "Início",
      "Usuários e papéis",
      "Integrações",
      "Mapeamento de status",
    ]);
    expect(labelsFor("po")).toEqual(["Início", "Mapeamento de status"]);
    expect(labelsFor("tech_lead")).toEqual(["Início"]);
  });

  it("users.manage restrito a projeto não basta", () => {
    const items = menuFor([
      { permission: "users.manage", projectId: "0190a000-0000-7000-8000-000000000001" },
    ]);
    expect(items.map((i) => i.label)).toEqual(["Início"]);
  });

  it("rótulo do papel principal", () => {
    expect(primaryRoleLabel(["developer", "tenant_admin"])).toBe("Tenant Admin");
    expect(primaryRoleLabel([])).toBeNull();
  });
});
