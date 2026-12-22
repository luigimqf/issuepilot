import { BASE_ROLES, type RoleKey } from "@issue-pilot/domain";
import { describe, expect, it } from "vitest";
import { MENU, menuFor, primaryRoleLabel } from "../lib/menu";

describe("menu por permissão", () => {
  it("Tenant Admin vê Usuários e papéis", () => {
    const items = menuFor([{ permission: "users.manage", projectId: null }]);
    expect(items.map((i) => i.label)).toEqual([
      "Início",
      "Usuários e papéis",
      "Projetos",
      "Meus dispositivos",
      "Minha conta",
    ]);
  });

  it("Tech Lead não vê Usuários e papéis", () => {
    const items = menuFor([
      { permission: "rules.manage", projectId: null },
      { permission: "pipeline.execute", projectId: null },
    ]);
    expect(items.map((i) => i.label)).toEqual([
      "Início",
      "Projetos",
      "Regras",
      "Meus dispositivos",
      "Minha conta",
    ]);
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
      "Base de conhecimento",
      "Aprovações pendentes",
      "Auditoria",
      "Meus dispositivos",
      "Minha conta",
    ]);
    expect(labelsFor("po")).toEqual([
      "Início",
      "Projetos",
      "Mapeamento de status",
      "Perfil da empresa",
      "Templates de tarefa",
      "Base de conhecimento",
      "Aprovações pendentes",
      "Meus dispositivos",
      "Minha conta",
    ]);
    expect(labelsFor("tech_lead")).toEqual([
      "Início",
      "Projetos",
      "Templates de tarefa",
      "Regras",
      "Base de conhecimento",
      "Aprovações pendentes",
      "Auditoria",
      "Meus dispositivos",
      "Minha conta",
    ]);
  });

  it("users.manage restrito a projeto não basta", () => {
    const items = menuFor([
      { permission: "users.manage", projectId: "0190a000-0000-7000-8000-000000000001" },
    ]);
    expect(items.map((i) => i.label)).toEqual([
      "Início",
      "Projetos",
      "Meus dispositivos",
      "Minha conta",
    ]);
  });

  it("Projetos para todos os papéis (/projetos), inclusive Developer, PO e Auditor", () => {
    for (const role of Object.keys(BASE_ROLES) as RoleKey[]) {
      const items = menuFor(
        BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId: null })),
      );
      expect(items.find((i) => i.label === "Projetos")?.href).toBe("/projetos");
    }
    expect(menuFor([]).map((i) => i.label)).toEqual([
      "Início",
      "Projetos",
      "Meus dispositivos",
      "Minha conta",
    ]);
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
    expect(labelsFor("developer")).toEqual([
      "Início",
      "Projetos",
      "Meus dispositivos",
      "Minha conta",
    ]);
    // Feature 015: o Auditor ganhou a tela dele.
    expect(labelsFor("auditor")).toEqual([
      "Início",
      "Projetos",
      "Auditoria",
      "Meus dispositivos",
      "Minha conta",
    ]);
  });

  it("Templates de tarefa aparece com a permissão em qualquer escopo; Perfil da empresa, só no tenant inteiro", () => {
    const projectId = "0190a000-0000-7000-8000-000000000001";
    const restricted = menuFor([
      { permission: "issue_templates.manage", projectId },
      { permission: "company_profile.manage", projectId },
    ]);
    expect(restricted.map((i) => i.label)).toEqual([
      "Início",
      "Projetos",
      "Templates de tarefa",
      "Meus dispositivos",
      "Minha conta",
    ]);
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
    expect(restricted.map((i) => i.label)).toEqual([
      "Início",
      "Projetos",
      "Regras",
      "Meus dispositivos",
      "Minha conta",
    ]);
    expect(restricted.find((i) => i.label === "Regras")?.href).toBe("/regras");
  });

  it("rótulo do papel principal", () => {
    expect(primaryRoleLabel(["developer", "tenant_admin"])).toBe("Tenant Admin");
    expect(primaryRoleLabel([])).toBeNull();
  });

  // Feature 006.
  it("Base de conhecimento para quem envia documentos (Admin, Tech Lead e PO), em qualquer escopo", () => {
    const labelsFor = (role: RoleKey, projectId: string | null = null) =>
      menuFor(BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId }))).map(
        (i) => i.label,
      );
    for (const role of ["tenant_admin", "tech_lead", "po"] as const) {
      expect(labelsFor(role)).toContain("Base de conhecimento");
    }
    // PO restrito a um projeto também entra: a tela mostra só o que o escopo dele alcança.
    expect(labelsFor("po", "0190a000-0000-7000-8000-000000000001")).toContain(
      "Base de conhecimento",
    );
    for (const role of ["developer", "auditor"] as const) {
      expect(labelsFor(role)).not.toContain("Base de conhecimento");
    }
    const item = menuFor([{ permission: "knowledge.upload", projectId: null }]).find(
      (i) => i.label === "Base de conhecimento",
    );
    expect(item).toMatchObject({ href: "/base-de-conhecimento", icon: "book" });
  });

  // Feature 007.
  it("Meus dispositivos e Minha conta para todos os papéis, no fim do menu", () => {
    for (const role of Object.keys(BASE_ROLES) as RoleKey[]) {
      const items = menuFor(
        BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId: null })),
      );
      expect(items.at(-2)).toMatchObject({
        href: "/meus-dispositivos",
        label: "Meus dispositivos",
        icon: "laptop",
      });
    }
    expect(
      menuFor([])
        .slice(-2)
        .map((i) => i.label),
    ).toEqual(["Meus dispositivos", "Minha conta"]);
  });

  // Feature 012.
  it("Aprovações pendentes para quem decide overrides ou mudanças de escopo, em qualquer escopo", () => {
    const labelsFor = (role: RoleKey) =>
      menuFor(
        BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId: null })),
      ).map((i) => i.label);
    // Tenant Admin e Tech Lead decidem overrides; o PO, mudanças de escopo.
    for (const role of ["tenant_admin", "tech_lead", "po"] as const) {
      expect(labelsFor(role), role).toContain("Aprovações pendentes");
    }
    for (const role of ["developer", "auditor"] as const) {
      expect(labelsFor(role), role).not.toContain("Aprovações pendentes");
    }
    const projectId = "0190a000-0000-7000-8000-000000000001";
    for (const permission of ["overrides.approve", "scope_changes.approve"] as const) {
      const restricted = menuFor([{ permission, projectId }]);
      expect(
        restricted.map((i) => i.label),
        permission,
      ).toEqual(["Início", "Projetos", "Aprovações pendentes", "Meus dispositivos", "Minha conta"]);
      expect(restricted.find((i) => i.label === "Aprovações pendentes")?.href).toBe(
        "/aprovacoes-pendentes",
      );
    }
  });

  // Feature 015.
  it("Auditoria para quem tem audit.read, em qualquer escopo", () => {
    const labelsFor = (role: RoleKey, projectId: string | null = null) =>
      menuFor(BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId }))).map(
        (i) => i.label,
      );
    for (const role of ["tenant_admin", "tech_lead", "auditor"] as const) {
      expect(labelsFor(role), role).toContain("Auditoria");
    }
    for (const role of ["po", "developer"] as const) {
      expect(labelsFor(role), role).not.toContain("Auditoria");
    }
    const projectId = "0190a000-0000-7000-8000-000000000001";
    // Tech Lead e Auditor restritos a um projeto também entram: a tela mostra só o que o escopo alcança.
    expect(labelsFor("tech_lead", projectId)).toContain("Auditoria");
    expect(labelsFor("auditor", projectId)).toEqual([
      "Início",
      "Projetos",
      "Auditoria",
      "Meus dispositivos",
      "Minha conta",
    ]);
    expect(MENU.find((i) => i.label === "Auditoria")?.href).toBe("/auditoria");
  });
});
