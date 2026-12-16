// T11: GET /me, GET|PATCH /tenant, GET /roles (cenários "Login no console", "Autenticado sem tenant",
// "Configurações da pipeline" e "Limite de iterações inválido" na camada de API).
import { meSchema, roleListSchema, tenantSchema } from "@issue-pilot/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_CONFIG } from "../src/infra/tokens.js";
import {
  call,
  createTestApp,
  eventsOf,
  seedTenant,
  sessionToken,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
let acme: SeededTenant;

beforeAll(async () => {
  t = await createTestApp();
  acme = await seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      lead: { roles: [{ roleKey: "tech_lead", project: "Pagamentos" }] },
    },
  });
});

afterAll(async () => {
  await t?.close();
});

describe("GET /me — Login no console", () => {
  it("devolve usuário, tenant e permissões efetivas no formato do contrato", async () => {
    const res = await call(t.baseUrl, "GET", "/me", { token: acme.users.admin!.token });
    expect(res.status).toBe(200);
    const me = meSchema.parse(res.body);
    expect(me.tenant).toMatchObject({
      id: acme.id,
      name: "Acme",
      status: "active",
      gateIterationLimit: 3,
    });
    expect(me.user).toMatchObject({
      id: acme.users.admin!.id,
      email: acme.users.admin!.email,
      status: "active",
    });
    expect(me.user.roleAssignments).toEqual([
      { id: acme.users.admin!.assignmentIds[0], roleKey: "tenant_admin", projectId: null },
    ]);
    expect(me.permissions).toContainEqual({ permission: "users.manage", projectId: null });
    expect(me.user.lastLoginAt).toEqual(expect.any(String));
    expect(me.user.issueTrackerAccountLinked).toBe(false);
    expect(me.consoleUrl).toBe(t.app.get(APP_CONFIG).appUrl);
  });

  it("permissões restritas a projeto aparecem com o projectId", async () => {
    const res = await call(t.baseUrl, "GET", "/me", { token: acme.users.lead!.token });
    const me = meSchema.parse(res.body);
    expect(me.permissions).toContainEqual({
      permission: "rules.manage",
      projectId: acme.projects.Pagamentos,
    });
    expect(me.permissions.some((p) => p.permission === "users.manage")).toBe(false);
  });

  it("Autenticado sem tenant → 403 NO_TENANT", async () => {
    const res = await call(t.baseUrl, "GET", "/me", {
      token: sessionToken({ organizationId: null, email: "x@y.com" }),
    });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      code: "NO_TENANT",
      message: "Você ainda não foi convidado para nenhuma empresa.",
    });
  });

  it("sem sessão → 401", async () => {
    expect((await call(t.baseUrl, "GET", "/me")).status).toBe(401);
  });
});

describe("GET /tenant", () => {
  it("qualquer usuário do tenant lê o próprio tenant", async () => {
    const res = await call(t.baseUrl, "GET", "/tenant", { token: acme.users.lead!.token });
    expect(res.status).toBe(200);
    expect(tenantSchema.parse(res.body)).toMatchObject({
      id: acme.id,
      slug: acme.slug,
      scopeChangeApprover: "po_only",
    });
  });
});

describe("PATCH /tenant — Configurações da pipeline", () => {
  it("Tenant Admin define limite 5 e PO ou Tech Lead; grava tenant.settings_updated", async () => {
    const res = await call(t.baseUrl, "PATCH", "/tenant", {
      token: acme.users.admin!.token,
      body: { gateIterationLimit: 5, scopeChangeApprover: "po_or_tech_lead" },
    });
    expect(res.status).toBe(200);
    expect(tenantSchema.parse(res.body)).toMatchObject({
      gateIterationLimit: 5,
      scopeChangeApprover: "po_or_tech_lead",
    });

    const events = await eventsOf(t.db, acme.id, "tenant.settings_updated");
    expect(events.at(-1)).toMatchObject({
      actorType: "user",
      actorId: acme.users.admin!.id,
      payload: {
        changes: {
          gateIterationLimit: { from: 3, to: 5 },
          scopeChangeApprover: { from: "po_only", to: "po_or_tech_lead" },
        },
      },
    });
  });

  it("com po_or_tech_lead, o Tech Lead passa a decidir mudanças de escopo", async () => {
    const res = await call(t.baseUrl, "GET", "/me", { token: acme.users.lead!.token });
    expect(meSchema.parse(res.body).permissions).toContainEqual({
      permission: "scope_changes.approve",
      projectId: acme.projects.Pagamentos,
    });
  });

  it.each([0, 11])(
    "Limite de iterações inválido (%s) → 400 com a mensagem da spec",
    async (limit) => {
      const res = await call(t.baseUrl, "PATCH", "/tenant", {
        token: acme.users.admin!.token,
        body: { gateIterationLimit: limit },
      });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: "VALIDATION_ERROR",
        message: "O limite precisa estar entre 1 e 10.",
        details: [{ field: "gateIterationLimit", message: "O limite precisa estar entre 1 e 10." }],
      });
    },
  );

  it("sem users.manage → 403", async () => {
    const res = await call(t.baseUrl, "PATCH", "/tenant", {
      token: acme.users.lead!.token,
      body: { gateIterationLimit: 4 },
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "FORBIDDEN" });
  });

  it("sem mudança não grava evento", async () => {
    const before = await eventsOf(t.db, acme.id, "tenant.settings_updated");
    const res = await call(t.baseUrl, "PATCH", "/tenant", {
      token: acme.users.admin!.token,
      body: { gateIterationLimit: 5 },
    });
    expect(res.status).toBe(200);
    expect(await eventsOf(t.db, acme.id, "tenant.settings_updated")).toHaveLength(before.length);
  });
});

describe("PATCH /tenant — onboarding guiado (feature 008)", () => {
  it("tenant novo não tem etapa; cada etapa concluída é gravada, com evento, até done", async () => {
    const tenant = await seedTenant(t.db, {
      name: "Onboarding",
      users: {
        admin: { roles: [{ roleKey: "tenant_admin" }] },
        lead: { roles: [{ roleKey: "tech_lead" }] },
      },
    });
    const token = tenant.users.admin!.token;
    const before = await call(t.baseUrl, "GET", "/tenant", { token });
    expect(tenantSchema.parse(before.body).onboardingStep).toBeNull();

    for (const step of [
      "company",
      "integrations",
      "users",
      "rules_and_documents",
      "first_project",
      "done",
    ]) {
      const res = await call(t.baseUrl, "PATCH", "/tenant", {
        token,
        body: { onboardingStep: step },
      });
      expect(res.status).toBe(200);
      expect(tenantSchema.parse(res.body).onboardingStep).toBe(step);
    }
    const me = await call(t.baseUrl, "GET", "/me", { token });
    expect(meSchema.parse(me.body).tenant.onboardingStep).toBe("done");
    const events = await eventsOf(t.db, tenant.id, "tenant.settings_updated");
    expect(events).toHaveLength(6);
    expect(events[0]!.payload).toMatchObject({
      changes: { onboardingStep: { from: null, to: "company" } },
    });

    // Etapa desconhecida → 400; quem não tem users.manage não grava etapa.
    const invalid = await call(t.baseUrl, "PATCH", "/tenant", {
      token,
      body: { onboardingStep: "fim" },
    });
    expect(invalid.status).toBe(400);
    const lead = await call(t.baseUrl, "PATCH", "/tenant", {
      token: tenant.users.lead!.token,
      body: { onboardingStep: "company" },
    });
    expect(lead.status).toBe(403);
  });
});

describe("GET /roles", () => {
  it("lista os 5 papéis base com nomes e permissões", async () => {
    const res = await call(t.baseUrl, "GET", "/roles", { token: acme.users.lead!.token });
    expect(res.status).toBe(200);
    const { data } = roleListSchema.parse(res.body);
    expect(data?.map((r) => [r.key, r.name])).toEqual([
      ["tenant_admin", "Tenant Admin"],
      ["tech_lead", "Tech Lead"],
      ["po", "PO / PM"],
      ["developer", "Developer"],
      ["auditor", "Auditor"],
    ]);
    expect(data?.find((r) => r.key === "developer")?.permissions).toEqual(["pipeline.execute"]);
  });
});
