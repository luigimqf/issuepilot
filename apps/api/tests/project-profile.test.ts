// T15: API do perfil do projeto (RF-007, feature 004).
import { projectProfileSchema } from "@issue-pilot/contracts";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  seedTenant,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const newTenant = () =>
  seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos", "CRM"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      lead: { roles: [{ roleKey: "tech_lead" }] },
      leadPag: { roles: [{ roleKey: "tech_lead", project: "Pagamentos" }] },
      po: { roles: [{ roleKey: "po" }] },
      dev: { roles: [{ roleKey: "developer" }] },
      devPag: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
    },
  });

const path = (projectId: string) => `/projects/${projectId}/profile`;

const get = (tenant: SeededTenant, project: string, user = "admin") =>
  call(t.baseUrl, "GET", path(tenant.projects[project]!), { token: tenant.users[user]!.token });

const put = (tenant: SeededTenant, project: string, body: unknown, user = "lead") =>
  call(t.baseUrl, "PUT", path(tenant.projects[project]!), {
    token: tenant.users[user]!.token,
    body,
  });

const EMPTY = {
  stack: null,
  testCommand: null,
  lintCommand: null,
  typecheckCommand: null,
  buildCommand: null,
  branchConvention: null,
  commitConvention: null,
  prConvention: null,
};

const FULL = {
  stack: "Node 20 + NestJS",
  testCommand: "pnpm test",
  lintCommand: "pnpm lint",
  typecheckCommand: "pnpm typecheck",
  buildCommand: "pnpm build",
  branchConvention: "feat/{issueKey}-{slug}",
  commitConvention: "Conventional Commits",
  prConvention: "Título com a chave da tarefa",
};

describe("GET /projects/{projectId}/profile", () => {
  it("sem perfil salvo devolve todos os campos nulos", async () => {
    const tenant = await newTenant();
    const res = await get(tenant, "Pagamentos");
    expect(res.status).toBe(200);
    expect(projectProfileSchema.parse(res.body)).toEqual(EMPTY);
  });

  it("quem enxerga o projeto lê; sem acesso ao projeto → 404", async () => {
    const tenant = await newTenant();
    await put(tenant, "Pagamentos", FULL);
    for (const user of ["admin", "po", "dev", "devPag", "leadPag"]) {
      expect((await get(tenant, "Pagamentos", user)).body, user).toEqual(FULL);
    }
    expect(await get(tenant, "CRM", "devPag")).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND" },
    });
  });

  it("projeto inexistente, de outro tenant ou id inválido → 404", async () => {
    const [acme, globex] = [await newTenant(), await newTenant()];
    const token = acme.users.admin!.token;
    for (const id of [uuidv7(), globex.projects.Pagamentos!, "nao-e-uuid"]) {
      expect((await call(t.baseUrl, "GET", path(id), { token })).status, id).toBe(404);
    }
  });
});

describe("PUT /projects/{projectId}/profile", () => {
  it("cria no primeiro salvamento e grava project_profile.updated com o projeto", async () => {
    const tenant = await newTenant();
    const res = await put(tenant, "Pagamentos", {
      stack: "Node 20 + NestJS",
      testCommand: "pnpm test",
      lintCommand: "pnpm lint",
      buildCommand: "pnpm build",
    });
    expect(res.status).toBe(200);
    expect(projectProfileSchema.parse(res.body)).toEqual({
      ...EMPTY,
      stack: "Node 20 + NestJS",
      testCommand: "pnpm test",
      lintCommand: "pnpm lint",
      buildCommand: "pnpm build",
    });
    const events = await eventsOf(t.db, tenant.id, "project_profile.updated");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: tenant.users.lead!.id,
      projectId: tenant.projects.Pagamentos,
      payload: { changed: ["stack", "testCommand", "lintCommand", "buildCommand"] },
    });
    expect(JSON.stringify(events[0]!.payload)).not.toContain("pnpm");
  });

  it("substitui o perfil inteiro; o de outro projeto não muda", async () => {
    const tenant = await newTenant();
    await put(tenant, "Pagamentos", FULL);
    await put(tenant, "CRM", { stack: "Rails" });
    const res = await put(tenant, "Pagamentos", { testCommand: "  npm test  ", lintCommand: "" });
    expect(res.body).toEqual({ ...EMPTY, testCommand: "npm test" });
    expect((await get(tenant, "CRM")).body).toEqual({ ...EMPTY, stack: "Rails" });
  });

  it("limites → 400", async () => {
    const tenant = await newTenant();
    for (const body of [
      { stack: "x".repeat(2001) },
      { testCommand: "x".repeat(501) },
      { prConvention: "x".repeat(2001) },
      { buildCommand: 42 },
    ]) {
      expect(await put(tenant, "Pagamentos", body)).toMatchObject({
        status: 400,
        body: { code: "VALIDATION_ERROR" },
      });
    }
  });

  it("PO e Developer → 403; Developer sem acesso ao projeto → 404", async () => {
    const tenant = await newTenant();
    for (const user of ["po", "dev", "devPag"]) {
      expect(await put(tenant, "Pagamentos", FULL, user), user).toMatchObject({
        status: 403,
        body: { code: "FORBIDDEN" },
      });
    }
    expect((await put(tenant, "CRM", FULL, "devPag")).status).toBe(404);
    expect((await get(tenant, "Pagamentos")).body).toEqual(EMPTY);
  });

  it("Tech Lead restrito salva só o próprio projeto", async () => {
    const tenant = await newTenant();
    expect((await put(tenant, "Pagamentos", FULL, "leadPag")).status).toBe(200);
    expect((await put(tenant, "CRM", FULL, "leadPag")).status).toBe(404);
    expect((await get(tenant, "CRM")).body).toEqual(EMPTY);
  });

  it("projeto arquivado é aceito", async () => {
    const tenant = await newTenant();
    const archived = await call(t.baseUrl, "PATCH", `/projects/${tenant.projects.CRM}`, {
      token: tenant.users.admin!.token,
      body: { name: "CRM", archived: true },
    });
    expect(archived.status).toBe(200);
    expect((await put(tenant, "CRM", FULL)).status).toBe(200);
    expect((await get(tenant, "CRM")).body).toEqual(FULL);
  });

  it("projeto de outro tenant → 404 e nada é gravado lá", async () => {
    const [acme, globex] = [await newTenant(), await newTenant()];
    const res = await call(t.baseUrl, "PUT", path(globex.projects.Pagamentos!), {
      token: acme.users.admin!.token,
      body: FULL,
    });
    expect(res.status).toBe(404);
    expect((await get(globex, "Pagamentos")).body).toEqual(EMPTY);
  });
});
