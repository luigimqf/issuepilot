// T37: API do perfil do repositório (RF-007, feature 004, adendo de 2026-12-06).
// Um projeto pode ter repositórios com stacks diferentes: o repositório com perfil próprio usa a sua stack e os
// seus comandos no lugar dos do projeto, por inteiro.
import { repositoryProfileSchema } from "@issue-pilot/contracts";
import { repositoriesRepo } from "@issue-pilot/db";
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

type Fixture = SeededTenant & { repos: Record<string, string> };

async function newTenant(): Promise<Fixture> {
  const tenant = await seedTenant(t.db, {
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
  const repos: Record<string, string> = {};
  await t.db.withTenant(tenant.id, async (tx) => {
    for (const [name, project] of [
      ["api", "Pagamentos"],
      ["web", "Pagamentos"],
      ["crm", "CRM"],
    ] as const) {
      repos[name] = uuidv7();
      await repositoriesRepo.insertRepository(tx, {
        id: repos[name]!,
        tenantId: tenant.id,
        projectId: tenant.projects[project]!,
        provider: "github",
        externalId: uuidv7(),
        fullName: `acme/${name}-${uuidv7().slice(-6)}`,
        defaultBranch: "main",
      });
    }
  });
  return { ...tenant, repos };
}

const path = (repositoryId: string) => `/repositories/${repositoryId}/profile`;
const token = (tenant: Fixture, user: string) => tenant.users[user]!.token;

const get = (tenant: Fixture, repo: string, user = "admin") =>
  call(t.baseUrl, "GET", path(tenant.repos[repo]!), { token: token(tenant, user) });
const put = (tenant: Fixture, repo: string, body: unknown, user = "lead") =>
  call(t.baseUrl, "PUT", path(tenant.repos[repo]!), { token: token(tenant, user), body });
const del = (tenant: Fixture, repo: string, user = "lead") =>
  call(t.baseUrl, "DELETE", path(tenant.repos[repo]!), { token: token(tenant, user) });

const putProject = (tenant: Fixture, project: string, body: unknown) =>
  call(t.baseUrl, "PUT", `/projects/${tenant.projects[project]}/profile`, {
    token: token(tenant, "admin"),
    body,
  });

const GO = {
  stack: "Go 1.23",
  testCommand: "go test ./...",
  lintCommand: "golangci-lint run",
  typecheckCommand: null,
  buildCommand: "go build ./...",
};
const NEXT = {
  stack: "Next.js",
  testCommand: "pnpm test",
  lintCommand: null,
  typecheckCommand: "pnpm typecheck",
  buildCommand: null,
};
const EMPTY = {
  stack: null,
  testCommand: null,
  lintCommand: null,
  typecheckCommand: null,
  buildCommand: null,
};

describe("GET /repositories/{repositoryId}/profile", () => {
  it("sem perfil próprio devolve a parte técnica do perfil do projeto, com source project", async () => {
    const tenant = await newTenant();
    expect((await get(tenant, "web")).body).toEqual({ ...EMPTY, source: "project" });
    await putProject(tenant, "Pagamentos", { ...GO, branchConvention: "feat/{issueKey}-{slug}" });
    const res = await get(tenant, "web");
    expect(res.status).toBe(200);
    expect(repositoryProfileSchema.parse(res.body)).toEqual({ ...GO, source: "project" });
  });

  it("com perfil próprio devolve ele por inteiro: campo nulo não herda do projeto", async () => {
    const tenant = await newTenant();
    await putProject(tenant, "Pagamentos", GO);
    await put(tenant, "web", NEXT);
    expect((await get(tenant, "web")).body).toEqual({ ...NEXT, source: "repository" });
    expect((await get(tenant, "api")).body).toEqual({ ...GO, source: "project" });
  });

  it("quem enxerga o projeto lê; sem acesso, inexistente, id inválido ou de outro tenant → 404", async () => {
    const [tenant, globex] = [await newTenant(), await newTenant()];
    for (const user of ["admin", "po", "dev", "devPag", "leadPag"]) {
      expect((await get(tenant, "web", user)).status, user).toBe(200);
    }
    expect(await get(tenant, "crm", "devPag")).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND" },
    });
    for (const id of [uuidv7(), "nao-e-uuid", globex.repos.web!]) {
      const res = await call(t.baseUrl, "GET", path(id), { token: token(tenant, "admin") });
      expect(res.status, id).toBe(404);
    }
  });
});

describe("PUT /repositories/{repositoryId}/profile", () => {
  it("cria o perfil próprio e grava repository_profile.updated só com os nomes dos campos", async () => {
    const tenant = await newTenant();
    const res = await put(tenant, "web", { stack: "Next.js", testCommand: "pnpm test" });
    expect(res.status).toBe(200);
    expect(repositoryProfileSchema.parse(res.body)).toEqual({
      ...EMPTY,
      stack: "Next.js",
      testCommand: "pnpm test",
      source: "repository",
    });
    const events = await eventsOf(t.db, tenant.id, "repository_profile.updated");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: tenant.users.lead!.id,
      projectId: tenant.projects.Pagamentos,
      payload: { repositoryId: tenant.repos.web, changed: ["stack", "testCommand"] },
    });
    expect(JSON.stringify(events[0]!.payload)).not.toContain("pnpm");
  });

  it("substitui o perfil próprio inteiro; apara e transforma vazio em nulo", async () => {
    const tenant = await newTenant();
    await put(tenant, "web", NEXT);
    const res = await put(tenant, "web", { testCommand: "  npm test ", lintCommand: "" });
    expect(res.body).toEqual({ ...EMPTY, testCommand: "npm test", source: "repository" });
  });

  it("perfil próprio vazio continua sendo próprio (não volta ao projeto)", async () => {
    const tenant = await newTenant();
    await putProject(tenant, "Pagamentos", GO);
    expect((await put(tenant, "web", {})).body).toEqual({ ...EMPTY, source: "repository" });
    expect((await get(tenant, "web")).body).toEqual({ ...EMPTY, source: "repository" });
  });

  it("limites → 400", async () => {
    const tenant = await newTenant();
    for (const body of [
      { stack: "x".repeat(2001) },
      { testCommand: "x".repeat(501) },
      { buildCommand: 1 },
    ]) {
      expect(await put(tenant, "web", body)).toMatchObject({
        status: 400,
        body: { code: "VALIDATION_ERROR" },
      });
    }
  });

  it("PO e Developer → 403; projeto sem acesso → 404; Tech Lead restrito só no próprio projeto", async () => {
    const tenant = await newTenant();
    for (const user of ["po", "dev", "devPag"]) {
      expect(await put(tenant, "web", NEXT, user), user).toMatchObject({
        status: 403,
        body: { code: "FORBIDDEN" },
      });
    }
    expect((await put(tenant, "crm", NEXT, "leadPag")).status).toBe(404);
    expect((await put(tenant, "web", NEXT, "leadPag")).status).toBe(200);
    expect((await get(tenant, "crm")).body).toMatchObject({ source: "project" });
  });

  it("projeto arquivado é aceito; repositório de outro tenant → 404", async () => {
    const [tenant, globex] = [await newTenant(), await newTenant()];
    await call(t.baseUrl, "PATCH", `/projects/${tenant.projects.CRM}`, {
      token: token(tenant, "admin"),
      body: { name: "CRM", archived: true },
    });
    expect((await put(tenant, "crm", NEXT)).status).toBe(200);
    const other = await call(t.baseUrl, "PUT", path(globex.repos.web!), {
      token: token(tenant, "admin"),
      body: NEXT,
    });
    expect(other.status).toBe(404);
    expect((await get(globex, "web")).body).toMatchObject({ source: "project" });
  });
});

describe("DELETE /repositories/{repositoryId}/profile", () => {
  it("volta ao perfil do projeto, é idempotente e grava repository_profile.removed só quando havia perfil", async () => {
    const tenant = await newTenant();
    await putProject(tenant, "Pagamentos", GO);
    await put(tenant, "web", NEXT);
    expect((await del(tenant, "web")).status).toBe(204);
    expect((await get(tenant, "web")).body).toEqual({ ...GO, source: "project" });
    expect((await del(tenant, "web")).status).toBe(204);
    const events = await eventsOf(t.db, tenant.id, "repository_profile.removed");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      projectId: tenant.projects.Pagamentos,
      payload: { repositoryId: tenant.repos.web },
    });
  });

  it("permissões como no PUT", async () => {
    const tenant = await newTenant();
    await put(tenant, "web", NEXT);
    await put(tenant, "crm", NEXT);
    expect((await del(tenant, "web", "dev")).status).toBe(403);
    expect((await del(tenant, "web", "po")).status).toBe(403);
    expect((await del(tenant, "crm", "leadPag")).status).toBe(404);
    expect((await del(tenant, "web", "leadPag")).status).toBe(204);
    expect((await get(tenant, "crm")).body).toMatchObject({ source: "repository" });
  });
});

describe("desvincular o repositório", () => {
  it("apaga o perfil próprio junto", async () => {
    const tenant = await newTenant();
    await put(tenant, "web", NEXT);
    const unlinked = await call(t.baseUrl, "DELETE", `/repositories/${tenant.repos.web}`, {
      token: token(tenant, "admin"),
    });
    expect(unlinked.status).toBe(204);
    expect((await get(tenant, "web")).status).toBe(404);
  });
});
