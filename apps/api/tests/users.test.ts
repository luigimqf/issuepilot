// T12: GET /users, PATCH /users/{id}, POST /users/{id}/role-assignments, DELETE /role-assignments/{id}
// (cenários "Último Tenant Admin", "Sem permissão para gerenciar usuários", "Admin não informa conta de ninguém" e
// "Usuário só vê dados do próprio tenant" e "Recurso de outro tenant pelo id" na camada de API).
import { roleAssignmentSchema, userListSchema, userSchema } from "@issue-pilot/contracts";
import { identityRepo } from "@issue-pilot/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UserLifecycleHooks } from "../src/modules/identity/user-lifecycle.hooks.js";
import {
  call,
  createTestApp,
  eventsOf,
  issueCliToken,
  seedTenant,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
let acme: SeededTenant;
let globex: SeededTenant;
const deactivated: Array<{ tenantId: string; userId: string }> = [];

beforeAll(async () => {
  t = await createTestApp();
  t.app.get(UserLifecycleHooks).register({
    onUserDeactivated: async (_tx, ctx) => {
      deactivated.push(ctx);
    },
  });
  acme = await seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      lead: { roles: [{ roleKey: "tech_lead" }] },
      ana: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
    },
  });
  globex = await seedTenant(t.db, {
    name: "Globex",
    projects: ["Faturamento"],
    users: { admin: { roles: [{ roleKey: "tenant_admin" }] } },
  });
});

afterAll(async () => {
  await t?.close();
});

const asAdmin = (method: string, path: string, body?: unknown) =>
  call(t.baseUrl, method, path, { token: acme.users.admin!.token, body });

describe("GET /users", () => {
  it("Usuário só vê dados do próprio tenant, com papéis e paginação", async () => {
    const res = await asAdmin("GET", "/users");
    expect(res.status).toBe(200);
    const { data, meta } = userListSchema.parse(res.body);
    expect(data?.map((u) => u.id).sort()).toEqual(
      Object.values(acme.users)
        .map((u) => u.id)
        .sort(),
    );
    expect(meta).toEqual({ page: 1, pageSize: 20, total: 3 });
    expect(data?.find((u) => u.id === acme.users.ana!.id)?.roleAssignments).toEqual([
      {
        id: acme.users.ana!.assignmentIds[0],
        roleKey: "developer",
        projectId: acme.projects.Pagamentos,
      },
    ]);
  });

  it("busca por nome ou e-mail e pagina", async () => {
    const byName = userListSchema.parse((await asAdmin("GET", "/users?q=ana")).body);
    expect(byName.data?.map((u) => u.id)).toEqual([acme.users.ana!.id]);
    const page2 = userListSchema.parse((await asAdmin("GET", "/users?page=2&pageSize=2")).body);
    expect(page2.data).toHaveLength(1);
    expect(page2.meta).toEqual({ page: 2, pageSize: 2, total: 3 });
  });

  it("pageSize acima de 100 → 400", async () => {
    expect((await asAdmin("GET", "/users?pageSize=101")).status).toBe(400);
  });

  it("Sem permissão para gerenciar usuários (Tech Lead) → 403", async () => {
    const res = await call(t.baseUrl, "GET", "/users", { token: acme.users.lead!.token });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("PATCH /users/{id}", () => {
  it("Recurso de outro tenant pelo id → 404", async () => {
    const res = await asAdmin("PATCH", `/users/${globex.users.admin!.id}`, {
      status: "deactivated",
    });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: "NOT_FOUND" });
  });

  it("a conta do Jira é recusada, sozinha ou com outro campo (ADR-0016)", async () => {
    const path = `/users/${acme.users.ana!.id}`;
    for (const body of [
      { issueTrackerAccountId: "acc-1" },
      { issueTrackerAccountId: null },
      { status: "deactivated", issueTrackerAccountId: "acc-1" },
    ]) {
      const res = await asAdmin("PATCH", path, body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "VALIDATION_ERROR" });
    }
    const user = await t.db.withTenant(acme.id, (tx) =>
      identityRepo.findUserById(tx, acme.users.ana!.id),
    );
    expect(user).toMatchObject({ status: "active", issueTrackerAccountId: null });
  });

  it("a lista diz só se a conta está vinculada; o id e o nome da conta nunca saem", async () => {
    await t.db.withTenant(acme.id, (tx) =>
      identityRepo.setTrackerAccount(tx, acme.users.ana!.id, {
        accountId: "acc-secreta",
        accountName: "Ana no Jira",
      }),
    );
    const res = await asAdmin("GET", "/users");
    const linked = new Map(
      userListSchema.parse(res.body).data!.map((u) => [u.id, u.issueTrackerAccountLinked]),
    );
    expect(linked.get(acme.users.ana!.id)).toBe(true);
    expect(linked.get(acme.users.lead!.id)).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/acc-secreta|Ana no Jira|issueTrackerAccountId/);
  });

  it("desativar solta a conta, com o evento na mesma transação; sem conta, sem evento", async () => {
    const res = await asAdmin("PATCH", `/users/${acme.users.ana!.id}`, { status: "deactivated" });
    expect(userSchema.parse(res.body).issueTrackerAccountLinked).toBe(false);
    const events = await eventsOf(t.db, acme.id, "user.issue_tracker_account_unlinked");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: "user",
      actorId: acme.users.admin!.id,
      payload: { userId: acme.users.ana!.id, provider: "jira", reason: "user_deactivated" },
    });
    const user = await t.db.withTenant(acme.id, (tx) =>
      identityRepo.findUserById(tx, acme.users.ana!.id),
    );
    expect(user).toMatchObject({
      issueTrackerAccountId: null,
      issueTrackerAccountName: null,
      issueTrackerAutoLinkDisabledAt: null,
    });
    await asAdmin("PATCH", `/users/${acme.users.ana!.id}`, { status: "active" });
    await asAdmin("PATCH", `/users/${acme.users.ana!.id}`, { status: "deactivated" });
    expect(await eventsOf(t.db, acme.id, "user.issue_tracker_account_unlinked")).toHaveLength(1);
    await asAdmin("PATCH", `/users/${acme.users.ana!.id}`, { status: "active" });
  });

  it("desativar chama o gancho onUserDeactivated e grava user.deactivated; reativar grava user.reactivated", async () => {
    const res = await asAdmin("PATCH", `/users/${acme.users.ana!.id}`, { status: "deactivated" });
    expect(res.status).toBe(200);
    expect(userSchema.parse(res.body).status).toBe("deactivated");
    expect(deactivated).toContainEqual({ tenantId: acme.id, userId: acme.users.ana!.id });
    expect((await eventsOf(t.db, acme.id, "user.deactivated")).at(-1)).toMatchObject({
      payload: { userId: acme.users.ana!.id },
    });
    // A sessão da pessoa desativada deixa de valer.
    expect((await call(t.baseUrl, "GET", "/me", { token: acme.users.ana!.token })).status).toBe(
      403,
    );

    const back = await asAdmin("PATCH", `/users/${acme.users.ana!.id}`, { status: "active" });
    expect(userSchema.parse(back.body).status).toBe("active");
    expect((await eventsOf(t.db, acme.id, "user.reactivated")).at(-1)).toMatchObject({
      payload: { userId: acme.users.ana!.id },
    });
  });

  it("não desativa o único Tenant Admin → 409 LAST_TENANT_ADMIN", async () => {
    const res = await asAdmin("PATCH", `/users/${acme.users.admin!.id}`, { status: "deactivated" });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: "LAST_TENANT_ADMIN",
      message: "O tenant precisa ter pelo menos um Tenant Admin.",
    });
  });

  it("corpo vazio → 400", async () => {
    expect((await asAdmin("PATCH", `/users/${acme.users.ana!.id}`, {})).status).toBe(400);
  });
});

describe("POST /users/{id}/role-assignments", () => {
  it("atribui papel restrito a projeto e grava role.assigned", async () => {
    const res = await asAdmin("POST", `/users/${acme.users.ana!.id}/role-assignments`, {
      roleKey: "auditor",
      projectId: acme.projects.Pagamentos,
    });
    expect(res.status).toBe(201);
    expect(roleAssignmentSchema.parse(res.body)).toMatchObject({
      roleKey: "auditor",
      projectId: acme.projects.Pagamentos,
    });
    expect((await eventsOf(t.db, acme.id, "role.assigned")).at(-1)).toMatchObject({
      actorId: acme.users.admin!.id,
      projectId: acme.projects.Pagamentos,
      payload: {
        userId: acme.users.ana!.id,
        roleKey: "auditor",
        projectId: acme.projects.Pagamentos,
      },
    });
  });

  it("mesmo papel no mesmo escopo → 409", async () => {
    const res = await asAdmin("POST", `/users/${acme.users.ana!.id}/role-assignments`, {
      roleKey: "auditor",
      projectId: acme.projects.Pagamentos,
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "CONFLICT" });
  });

  it("projeto de outro tenant → 404", async () => {
    const res = await asAdmin("POST", `/users/${acme.users.ana!.id}/role-assignments`, {
      roleKey: "developer",
      projectId: globex.projects.Faturamento,
    });
    expect(res.status).toBe(404);
  });

  it("usuário de outro tenant → 404", async () => {
    const res = await asAdmin("POST", `/users/${globex.users.admin!.id}/role-assignments`, {
      roleKey: "auditor",
    });
    expect(res.status).toBe(404);
  });

  it("papel inválido → 400", async () => {
    const res = await asAdmin("POST", `/users/${acme.users.ana!.id}/role-assignments`, {
      roleKey: "gestao",
    });
    expect(res.status).toBe(400);
  });
});

describe("DELETE /role-assignments/{id}", () => {
  it("Último Tenant Admin: remover o próprio papel → 409 com a mensagem da spec", async () => {
    const res = await asAdmin("DELETE", `/role-assignments/${acme.users.admin!.assignmentIds[0]}`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: "LAST_TENANT_ADMIN",
      message: "O tenant precisa ter pelo menos um Tenant Admin.",
    });
  });

  it("com outro Tenant Admin, remove e grava role.unassigned", async () => {
    const assigned = await asAdmin("POST", `/users/${acme.users.lead!.id}/role-assignments`, {
      roleKey: "tenant_admin",
    });
    expect(assigned.status).toBe(201);
    const res = await asAdmin("DELETE", `/role-assignments/${acme.users.admin!.assignmentIds[0]}`);
    expect(res.status).toBe(204);
    expect((await eventsOf(t.db, acme.id, "role.unassigned")).at(-1)).toMatchObject({
      payload: { userId: acme.users.admin!.id, roleKey: "tenant_admin", projectId: null },
    });
  });

  it("atribuição de outro tenant → 404", async () => {
    const res = await call(
      t.baseUrl,
      "DELETE",
      `/role-assignments/${globex.users.admin!.assignmentIds[0]}`,
      {
        token: acme.users.lead!.token,
      },
    );
    expect(res.status).toBe(404);
  });
});

describe("desativar usuário revoga os tokens de CLI (feature 007)", () => {
  it("todos os tokens da pessoa, na mesma transação, com um evento por token; os dos outros ficam", async () => {
    const tenant = await seedTenant(t.db, {
      name: "Initech",
      users: {
        admin: { roles: [{ roleKey: "tenant_admin" }] },
        ana: { roles: [{ roleKey: "developer" }] },
        bia: { roles: [{ roleKey: "developer" }] },
      },
    });
    const anaTokens = [
      await issueCliToken(t.baseUrl, tenant.users.ana!.token, { clientLabel: "notebook-ana" }),
      await issueCliToken(t.baseUrl, tenant.users.ana!.token, { clientLabel: "desktop-ana" }),
    ];
    const biaToken = await issueCliToken(t.baseUrl, tenant.users.bia!.token);

    const res = await call(t.baseUrl, "PATCH", `/users/${tenant.users.ana!.id}`, {
      token: tenant.users.admin!.token,
      body: { status: "deactivated" },
    });
    expect(res.status).toBe(200);

    for (const issued of anaTokens) {
      const blocked = await call(t.baseUrl, "GET", "/me", { token: issued.token });
      expect(blocked.status).toBe(401);
      expect(blocked.body).toEqual({
        code: "TOKEN_REVOKED",
        message: "Sua sessão foi encerrada. Rode /issue-pilot:login.",
      });
    }
    expect((await call(t.baseUrl, "GET", "/me", { token: biaToken.token })).status).toBe(200);

    const events = await eventsOf(t.db, tenant.id, "cli_token.revoked");
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.payload.cliTokenId).sort()).toEqual(
      anaTokens.map((issued) => issued.id).sort(),
    );
    for (const event of events) {
      expect(event).toMatchObject({
        actorType: "user",
        actorId: tenant.users.admin!.id,
        payload: { reason: "user_deactivated", userId: tenant.users.ana!.id },
      });
    }

    const listed = await call<{ data: unknown[] }>(
      t.baseUrl,
      "GET",
      `/cli/tokens?userId=${tenant.users.ana!.id}`,
      { token: tenant.users.admin!.token },
    );
    expect(listed.body.data).toEqual([]);
  });
});
