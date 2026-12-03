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
