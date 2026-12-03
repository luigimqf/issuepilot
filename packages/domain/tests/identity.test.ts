import { describe, expect, it } from "vitest";
import {
  assertKeepsTenantAdmin,
  BASE_ROLES,
  can,
  DomainError,
  hasAccessToProject,
  invitationExpiresAt,
  isInvitationExpired,
  isValidGateIterationLimit,
  isValidSlug,
  PERMISSIONS,
  resolveEffectivePermissions,
  ROLE_KEYS,
  type RoleAssignmentGrant,
} from "../src/index.js";

const PAGAMENTOS = "0190a000-0000-7000-8000-000000000001";
const CHECKOUT = "0190a000-0000-7000-8000-000000000002";

function grant(
  roleKey: (typeof ROLE_KEYS)[number],
  projectId: string | null = null,
): RoleAssignmentGrant {
  return { roleKey, permissions: BASE_ROLES[roleKey].permissions, projectId };
}

describe("matriz dos papéis base (PRD §2)", () => {
  const expected: Record<string, string[]> = {
    tenant_admin: [
      "users.manage",
      "integrations.manage",
      "status_mappings.manage",
      "company_profile.manage",
      "projects.manage",
      "rules.manage",
      "issue_templates.manage",
      "knowledge.upload",
      "overrides.approve",
      "audit.read",
      "config_health.read",
    ],
    tech_lead: [
      "projects.manage",
      "rules.manage",
      "issue_templates.manage",
      "knowledge.upload",
      "pipeline.execute",
      "overrides.approve",
      "audit.read",
      "config_health.read",
    ],
    po: [
      "status_mappings.manage",
      "company_profile.manage",
      "issue_templates.manage",
      "knowledge.upload",
      "scope_changes.approve",
    ],
    developer: ["pipeline.execute"],
    auditor: ["audit.read"],
  };

  it.each(ROLE_KEYS)("%s", (key) => {
    expect([...BASE_ROLES[key].permissions].sort()).toEqual([...expected[key]!].sort());
  });

  it("nomes em pt-BR da spec", () => {
    expect(ROLE_KEYS.map((k) => BASE_ROLES[k].name)).toEqual([
      "Tenant Admin",
      "Tech Lead",
      "PO / PM",
      "Developer",
      "Auditor",
    ]);
  });

  it("toda permissão da matriz existe no catálogo", () => {
    for (const key of ROLE_KEYS) {
      for (const p of BASE_ROLES[key].permissions) expect(PERMISSIONS).toContain(p);
    }
  });
});

describe("resolveEffectivePermissions", () => {
  const poOnly = { scopeChangeApprover: "po_only" as const };

  it("atribuição no tenant inteiro vale com projectId nulo", () => {
    const perms = resolveEffectivePermissions([grant("developer")], poOnly);
    expect(perms).toEqual([{ permission: "pipeline.execute", projectId: null }]);
  });

  it("atribuição restrita vale só para o projeto", () => {
    const perms = resolveEffectivePermissions([grant("developer", PAGAMENTOS)], poOnly);
    expect(perms).toEqual([{ permission: "pipeline.execute", projectId: PAGAMENTOS }]);
  });

  it("permissão no tenant inteiro absorve a mesma permissão restrita", () => {
    const perms = resolveEffectivePermissions(
      [grant("developer", PAGAMENTOS), grant("tech_lead")],
      poOnly,
    );
    expect(perms.filter((p) => p.permission === "pipeline.execute")).toEqual([
      { permission: "pipeline.execute", projectId: null },
    ]);
  });

  it("sem duplicatas", () => {
    const perms = resolveEffectivePermissions(
      [
        grant("developer", PAGAMENTOS),
        grant("developer", PAGAMENTOS),
        grant("auditor"),
        grant("auditor"),
      ],
      poOnly,
    );
    expect(perms).toHaveLength(2);
  });

  it("Tech Lead decide escopo só quando o tenant permite (po_or_tech_lead)", () => {
    const withoutSetting = resolveEffectivePermissions([grant("tech_lead")], poOnly);
    expect(can(withoutSetting, "scope_changes.approve")).toBe(false);
    const withSetting = resolveEffectivePermissions([grant("tech_lead", PAGAMENTOS)], {
      scopeChangeApprover: "po_or_tech_lead",
    });
    expect(can(withSetting, "scope_changes.approve", PAGAMENTOS)).toBe(true);
    expect(can(withSetting, "scope_changes.approve", CHECKOUT)).toBe(false);
  });

  it("sem atribuições, nenhuma permissão", () => {
    expect(resolveEffectivePermissions([], poOnly)).toEqual([]);
  });
});

describe("can e hasAccessToProject", () => {
  const perms = resolveEffectivePermissions([grant("developer", PAGAMENTOS), grant("auditor")], {
    scopeChangeApprover: "po_only",
  });

  it("permissão do tenant inteiro vale em qualquer projeto e sem projeto", () => {
    expect(can(perms, "audit.read")).toBe(true);
    expect(can(perms, "audit.read", CHECKOUT)).toBe(true);
  });

  it("permissão restrita vale só no projeto dela", () => {
    expect(can(perms, "pipeline.execute", PAGAMENTOS)).toBe(true);
    expect(can(perms, "pipeline.execute", CHECKOUT)).toBe(false);
  });

  it("sem projeto, exige a permissão no tenant inteiro", () => {
    expect(can(perms, "pipeline.execute")).toBe(false);
  });

  it("permissão que o usuário não tem", () => {
    expect(can(perms, "users.manage")).toBe(false);
  });

  it("acesso ao projeto: atribuição no tenant inteiro ou no próprio projeto", () => {
    expect(hasAccessToProject(perms, PAGAMENTOS)).toBe(true);
    expect(hasAccessToProject(perms, CHECKOUT)).toBe(true);
    const onlyProject = resolveEffectivePermissions([grant("developer", PAGAMENTOS)], {
      scopeChangeApprover: "po_only",
    });
    expect(hasAccessToProject(onlyProject, CHECKOUT)).toBe(false);
  });
});

describe("regra do último Tenant Admin", () => {
  const seats = [
    { assignmentId: "a1", userId: "u1", userActive: true },
    { assignmentId: "a2", userId: "u2", userActive: true },
  ];

  it("permite remover um admin quando sobra outro", () => {
    expect(() => assertKeepsTenantAdmin(seats, { removeAssignmentId: "a1" })).not.toThrow();
  });

  it("recusa remover o único admin", () => {
    const only = [seats[0]!];
    expect(() => assertKeepsTenantAdmin(only, { removeAssignmentId: "a1" })).toThrow(
      expect.objectContaining({ code: "LAST_TENANT_ADMIN" }),
    );
  });

  it("recusa desativar o único admin ativo", () => {
    const withInactive = [seats[0]!, { ...seats[1]!, userActive: false }];
    expect(() => assertKeepsTenantAdmin(withInactive, { deactivateUserId: "u1" })).toThrow(
      DomainError,
    );
  });

  it("admin desativado não conta como restante", () => {
    const withInactive = [seats[0]!, { ...seats[1]!, userActive: false }];
    expect(() => assertKeepsTenantAdmin(withInactive, { removeAssignmentId: "a1" })).toThrow(
      DomainError,
    );
  });

  it("mudança que não mexe em admin é permitida", () => {
    expect(() =>
      assertKeepsTenantAdmin([seats[0]!], { removeAssignmentId: "outra" }),
    ).not.toThrow();
    expect(() => assertKeepsTenantAdmin([seats[0]!], { deactivateUserId: "u9" })).not.toThrow();
  });
});

describe("slug do tenant", () => {
  it.each(["acme", "acme-2", "a1", "a".repeat(40)])("válido: %s", (slug) => {
    expect(isValidSlug(slug)).toBe(true);
  });
  it.each(["a", "Acme", "acme_2", "acme corp", "a".repeat(41), ""])("inválido: %s", (slug) => {
    expect(isValidSlug(slug)).toBe(false);
  });
});

describe("expiração de convite (7 dias)", () => {
  const created = new Date("2026-12-01T12:00:00Z");

  it("expira 7 dias depois", () => {
    expect(invitationExpiresAt(created).toISOString()).toBe("2026-12-08T12:00:00.000Z");
  });

  it("vale até o instante de expiração; depois, expirado", () => {
    const expiresAt = invitationExpiresAt(created);
    expect(isInvitationExpired(expiresAt, new Date("2026-12-08T11:59:59Z"))).toBe(false);
    expect(isInvitationExpired(expiresAt, new Date("2026-12-08T12:00:00Z"))).toBe(true);
    expect(isInvitationExpired(expiresAt, new Date("2026-12-09T12:00:00Z"))).toBe(true);
  });
});

describe("limite de iterações dos gates", () => {
  it.each([1, 3, 10])("válido: %s", (n) => expect(isValidGateIterationLimit(n)).toBe(true));
  it.each([0, 11, -1, 2.5, Number.NaN])("inválido: %s", (n) =>
    expect(isValidGateIterationLimit(n)).toBe(false),
  );
});
