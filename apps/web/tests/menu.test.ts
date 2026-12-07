import { BASE_ROLES, type RoleKey } from "@issue-pilot/domain";
import { describe, expect, it } from "vitest";
import { menuFor, primaryRoleLabel } from "../lib/menu";

describe("menu por permissão", () => {
  it("Tenant Admin vê Usuários e papéis", () => {
    const items = menuFor([{ permission: "users.manage", projectId: null }]);
    expect(items.map((i) => i.label)).toEqual(["Início", "Usuários e papéis", "Projetos"]);
  });

  it("Tech Lead não vê Usuários e papéis", () => {
    const items = menuFor([
      { permission: "rules.manage", projectId: null },
      { permission: "pipeline.execute", projectId: null },
    ]);
    expect(items.map((i) => i.label)).toEqual(["Início", "Projetos", "Regras"]);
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
      "Projetos",
      "Mapeamento de status",
      "Perfil da empresa",
      "Templates de tarefa",
      "Regras",
    ]);
    expect(labelsFor("po")).toEqual([
      "Início",
      "Projetos",
      "Mapeamento de status",
      "Perfil da empresa",
      "Templates de tarefa",
    ]);
    expect(labelsFor("tech_lead")).toEqual(["Início", "Projetos", "Templates de tarefa", "Regras"]);
  });

  it("users.manage restrito a projeto não basta", () => {
    const items = menuFor([
      { permission: "users.manage", projectId: "0190a000-0000-7000-8000-000000000001" },
    ]);
    expect(items.map((i) => i.label)).toEqual(["Início", "Projetos"]);
  });

  it("Projetos para todos os papéis (/projetos), inclusive Developer, PO e Auditor", () => {
    for (const role of Object.keys(BASE_ROLES) as RoleKey[]) {
      const items = menuFor(
        BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId: null })),
      );
      expect(items.find((i) => i.label === "Projetos")?.href).toBe("/projetos");
    }
    expect(menuFor([]).map((i) => i.label)).toEqual(["Início", "Projetos"]);
  });

  // Feature 004.
  it("Perfil da empresa para quem edita (PO e Tenant Admin); Templates para quem gerencia templates", () => {
    const labelsFor = (role: RoleKey) =>
      menuFor(
        BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId: null })),
      ).map((i) => i.label);
    for (const role of ["tenant_admin", "po"] as const) {
      expect(labelsFor(role)).toContain("Perfil da empresa");
      expect(labelsFor(role)).toContain("Templates de tarefa");
    }
    expect(labelsFor("tech_lead")).not.toContain("Perfil da empresa");
    expect(labelsFor("tech_lead")).toContain("Templates de tarefa");
    for (const role of ["developer", "auditor"] as const) {
      expect(labelsFor(role)).toEqual(["Início", "Projetos"]);
    }
  });

  it("Templates de tarefa aparece com a permissão em qualquer escopo; Perfil da empresa, só no tenant inteiro", () => {
    const projectId = "0190a000-0000-7000-8000-000000000001";
    const restricted = menuFor([
      { permission: "issue_templates.manage", projectId },
      { permission: "company_profile.manage", projectId },
    ]);
    expect(restricted.map((i) => i.label)).toEqual(["Início", "Projetos", "Templates de tarefa"]);
    expect(restricted.find((i) => i.label === "Templates de tarefa")?.href).toBe(
      "/templates-de-tarefa",
    );
    const wide = menuFor([{ permission: "company_profile.manage", projectId: null }]);
    expect(wide.find((i) => i.label === "Perfil da empresa")?.href).toBe("/perfil-da-empresa");
  });

  // Feature 005.
  it("Regras para quem gerencia regras (Tenant Admin e Tech Lead), em qualquer escopo", () => {
    const labelsFor = (role: RoleKey) =>
      menuFor(
        BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId: null })),
      ).map((i) => i.label);
    for (const role of ["tenant_admin", "tech_lead"] as const) {
      expect(labelsFor(role)).toContain("Regras");
    }
    for (const role of ["po", "developer", "auditor"] as const) {
      expect(labelsFor(role)).not.toContain("Regras");
    }
    // Tech Lead restrito a um projeto também entra: a tela mostra as regras que ele alcança.
    const restricted = menuFor([
      { permission: "rules.manage", projectId: "0190a000-0000-7000-8000-000000000001" },
    ]);
    expect(restricted.map((i) => i.label)).toEqual(["Início", "Projetos", "Regras"]);
    expect(restricted.find((i) => i.label === "Regras")?.href).toBe("/regras");
  });

  it("rótulo do papel principal", () => {
    expect(primaryRoleLabel(["developer", "tenant_admin"])).toBe("Tenant Admin");
    expect(primaryRoleLabel([])).toBeNull();
  });
});
