import { describe, expect, it } from "vitest";
import {
  auditVisibility,
  BASE_ROLES,
  canSeeAuditEvent,
  type EffectivePermission,
  type RoleKey,
} from "../src/index.js";

const permissionsOf = (role: RoleKey, projectId: string | null = null): EffectivePermission[] =>
  BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId }));

describe("quem vê o quê na auditoria (spec 015, P4)", () => {
  it.each<RoleKey>(["auditor", "tenant_admin", "tech_lead"])(
    "%s no tenant inteiro vê tudo",
    (role) => {
      expect(auditVisibility(permissionsOf(role))).toEqual({ kind: "all" });
    },
  );

  it.each<RoleKey>(["developer", "po"])("%s não tem `audit.read`: nada", (role) => {
    expect(auditVisibility(permissionsOf(role))).toBeNull();
    expect(auditVisibility(permissionsOf(role, "p1"))).toBeNull();
  });

  it("`audit.read` só em projetos: esses projetos, sem repetição", () => {
    expect(
      auditVisibility([
        ...permissionsOf("tech_lead", "p1"),
        ...permissionsOf("auditor", "p2"),
        ...permissionsOf("auditor", "p1"),
      ]),
    ).toEqual({ kind: "projects", projectIds: ["p1", "p2"] });
  });

  it("só contam os projetos em que a permissão é `audit.read`", () => {
    // Developer em p2 enxerga as tarefas de p2, mas não a auditoria de p2.
    expect(
      auditVisibility([...permissionsOf("auditor", "p1"), ...permissionsOf("developer", "p2")]),
    ).toEqual({ kind: "projects", projectIds: ["p1"] });
  });

  it("uma atribuição no tenant inteiro vale mais que as de projeto", () => {
    expect(
      auditVisibility([...permissionsOf("tech_lead", "p1"), ...permissionsOf("auditor")]),
    ).toEqual({ kind: "all" });
  });
});

describe("um evento dentro do escopo", () => {
  const all = { kind: "all" } as const;
  const p1 = { kind: "projects", projectIds: ["p1"] } as const;
  const event = (
    eventType: string,
    projectId: string | null,
    payload: Record<string, unknown> = {},
  ) => ({ eventType, projectId, payload });

  it("escopo de tenant vê qualquer evento", () => {
    expect(canSeeAuditEvent(all, event("user.deactivated", null))).toBe(true);
    expect(canSeeAuditEvent(all, event("issue.transitioned", "p9"))).toBe(true);
  });

  it("escopo de projeto: eventos dos projetos dele, pela coluna", () => {
    expect(canSeeAuditEvent(p1, event("issue.transitioned", "p1"))).toBe(true);
    expect(canSeeAuditEvent(p1, event("issue.transitioned", "p2"))).toBe(false);
    expect(canSeeAuditEvent(p1, event("rule.version_created", "p2"))).toBe(false);
  });

  it("escopo de projeto: papel atribuído ou removido no projeto dele continua só do tenant", () => {
    for (const type of ["role.assigned", "role.unassigned"]) {
      expect(canSeeAuditEvent(p1, event(type, "p1", { projectId: "p1" })), type).toBe(false);
      expect(canSeeAuditEvent(all, event(type, "p1")), type).toBe(true);
    }
    // Configuração do projeto não é evento de usuário.
    expect(canSeeAuditEvent(p1, event("status_mapping.updated", "p1"))).toBe(true);
  });

  it("escopo de projeto: eventos de projeto e repositório antigos, pelo payload", () => {
    expect(canSeeAuditEvent(p1, event("repository.linked", null, { projectId: "p1" }))).toBe(true);
    expect(canSeeAuditEvent(p1, event("project.updated", null, { projectId: "p2" }))).toBe(false);
    // O payload só vale para os tipos gravados sem a coluna: `role.assigned` de tenant leva `projectId: null`,
    // e um tipo qualquer com `projectId` no payload não entra por essa porta.
    expect(canSeeAuditEvent(p1, event("role.assigned", null, { projectId: "p1" }))).toBe(false);
  });

  it("escopo de projeto: sem projeto, só os eventos de regra", () => {
    for (const type of ["rule.version_created", "rule.approved", "rule.rejected", "rule.archived"])
      expect(canSeeAuditEvent(p1, event(type, null)), type).toBe(true);
    for (const type of [
      "user.deactivated",
      "integration.connected",
      "tenant.settings_updated",
      "company_profile.updated",
      "knowledge.document_uploaded",
      "issue_template.created",
      "cli_token.issued",
    ])
      expect(canSeeAuditEvent(p1, event(type, null)), type).toBe(false);
  });
});
