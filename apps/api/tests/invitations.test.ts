// T13: GET|POST /invitations, DELETE /invitations/{id}, aceitação no primeiro login e expiração de 7 dias.
import { invitationListSchema, invitationSchema, meSchema } from "@issue-pilot/contracts";
import { identityRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
let globex: SeededTenant;

beforeAll(async () => {
  t = await createTestApp();
  acme = await seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos", "Checkout"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      lead: { roles: [{ roleKey: "tech_lead" }] },
    },
  });
  globex = await seedTenant(t.db, { name: "Globex", projects: ["Faturamento"], users: {} });
});

afterAll(async () => {
  await t?.close();
});

const asAdmin = (method: string, path: string, body?: unknown) =>
  call(t.baseUrl, method, path, { token: acme.users.admin!.token, body });

const DAY = 24 * 60 * 60 * 1000;

describe("Convidar com papel restrito a projeto", () => {
  const email = "ana@acme.com";
  let invitationId: string;

  it("cria o convite pendente (7 dias), envia pelo provedor e grava invitation.created", async () => {
    const res = await asAdmin("POST", "/invitations", {
      email,
      roles: [{ roleKey: "developer", projectId: acme.projects.Pagamentos }],
    });
    expect(res.status).toBe(201);
    const invitation = invitationSchema.parse(res.body);
    invitationId = invitation.id;
    expect(invitation).toMatchObject({
      email,
      status: "pending",
      roles: [{ roleKey: "developer", projectId: acme.projects.Pagamentos }],
    });
    const ttl = new Date(invitation.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(7 * DAY - 60_000);
    expect(ttl).toBeLessThanOrEqual(7 * DAY);

    expect([...t.fake.invitations.values()]).toContainEqual({
      email,
      organizationId: acme.orgId,
      revoked: false,
    });
    const events = await eventsOf(t.db, acme.id, "invitation.created");
    expect(events.at(-1)).toMatchObject({
      actorType: "user",
      actorId: acme.users.admin!.id,
      payload: {
        invitationId,
        roles: [{ roleKey: "developer", projectId: acme.projects.Pagamentos }],
      },
    });
  });

  it("ao aceitar (primeiro login), Ana tem pipeline.execute só em Pagamentos", async () => {
    const token = sessionToken({
      organizationId: acme.orgId,
      email: "Ana@Acme.com",
      name: "Ana Souza",
    });
    const res = await call(t.baseUrl, "GET", "/me", { token });
    expect(res.status).toBe(200);
    const me = meSchema.parse(res.body);
    expect(me.user).toMatchObject({ email: "ana@acme.com", name: "Ana Souza", status: "active" });
    expect(me.permissions).toEqual([
      { permission: "pipeline.execute", projectId: acme.projects.Pagamentos },
    ]);

    const list = invitationListSchema.parse((await asAdmin("GET", "/invitations")).body);
    expect(list.data?.find((i) => i.id === invitationId)?.status).toBe("accepted");
    expect((await eventsOf(t.db, acme.id, "invitation.accepted")).at(-1)).toMatchObject({
      actorType: "user",
      actorId: me.user.id,
      payload: { invitationId, userId: me.user.id },
    });
    expect((await eventsOf(t.db, acme.id, "role.assigned")).at(-1)).toMatchObject({
      projectId: acme.projects.Pagamentos,
      payload: { userId: me.user.id, roleKey: "developer" },
    });

    // Segundo acesso: já é User, não depende mais do convite.
    expect((await call(t.baseUrl, "GET", "/me", { token })).status).toBe(200);
  });

  it("a pessoa já faz parte do tenant → 409", async () => {
    const res = await asAdmin("POST", "/invitations", { email, roles: [{ roleKey: "auditor" }] });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: "Esta pessoa já faz parte da empresa.",
    });
  });
});

describe("validação e permissão", () => {
  it("E-mail inválido no convite → 400 com a mensagem da spec", async () => {
    const res = await asAdmin("POST", "/invitations", {
      email: "ana@",
      roles: [{ roleKey: "developer" }],
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Informe um e-mail válido.",
    });
  });

  it("sem papéis → 400", async () => {
    expect(
      (await asAdmin("POST", "/invitations", { email: "bia@acme.com", roles: [] })).status,
    ).toBe(400);
  });

  it("Convite duplicado → 409 com a mensagem da spec", async () => {
    expect(
      (
        await asAdmin("POST", "/invitations", {
          email: "caio@acme.com",
          roles: [{ roleKey: "po" }],
        })
      ).status,
    ).toBe(201);
    const res = await asAdmin("POST", "/invitations", {
      email: "CAIO@acme.com",
      roles: [{ roleKey: "po" }],
    });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: "CONFLICT",
      message: "Já existe um convite pendente para este e-mail.",
    });
  });

  it("projeto de outro tenant → 404", async () => {
    const res = await asAdmin("POST", "/invitations", {
      email: "dora@acme.com",
      roles: [{ roleKey: "developer", projectId: globex.projects.Faturamento }],
    });
    expect(res.status).toBe(404);
  });

  it("Sem permissão para gerenciar usuários: Tech Lead chama POST /invitations → 403", async () => {
    const res = await call(t.baseUrl, "POST", "/invitations", {
      token: acme.users.lead!.token,
      body: { email: "eva@acme.com", roles: [{ roleKey: "developer" }] },
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("Convite expirado", () => {
  const email = "fabio@acme.com";

  it("convite enviado há 8 dias: a pessoa tenta aceitar → 410 com a mensagem da spec", async () => {
    await t.db.withTenant(acme.id, (tx) =>
      identityRepo.insertInvitation(tx, {
        id: uuidv7(),
        tenantId: acme.id,
        email,
        roles: [{ roleKey: "developer" }],
        invitedBy: acme.users.admin!.id,
        createdAt: new Date(Date.now() - 8 * DAY),
        expiresAt: new Date(Date.now() - DAY),
      }),
    );
    const res = await call(t.baseUrl, "GET", "/me", {
      token: sessionToken({ organizationId: acme.orgId, email }),
    });
    expect(res.status).toBe(410);
    expect(res.body).toEqual({
      code: "INVITATION_EXPIRED",
      message: "Este convite expirou. Peça um novo ao administrador.",
    });
    const expired = invitationListSchema.parse(
      (await asAdmin("GET", "/invitations?status=expired")).body,
    );
    expect(expired.data?.map((i) => i.email)).toContain(email);
  });

  it("o Admin pode convidar o mesmo e-mail de novo", async () => {
    const res = await asAdmin("POST", "/invitations", { email, roles: [{ roleKey: "developer" }] });
    expect(res.status).toBe(201);
    const pending = invitationListSchema.parse(
      (await asAdmin("GET", "/invitations?status=pending")).body,
    );
    expect(pending.data?.filter((i) => i.email === email)).toHaveLength(1);
  });
});

describe("DELETE /invitations/{id}", () => {
  it("revoga o convite pendente (provedor + evento); a pessoa não entra mais", async () => {
    const email = "gil@acme.com";
    const created = invitationSchema.parse(
      (await asAdmin("POST", "/invitations", { email, roles: [{ roleKey: "auditor" }] })).body,
    );
    const res = await asAdmin("DELETE", `/invitations/${created.id}`);
    expect(res.status).toBe(204);
    expect([...t.fake.invitations.values()].find((i) => i.email === email)?.revoked).toBe(true);
    expect((await eventsOf(t.db, acme.id, "invitation.revoked")).at(-1)).toMatchObject({
      payload: { invitationId: created.id },
    });
    const login = await call(t.baseUrl, "GET", "/me", {
      token: sessionToken({ organizationId: acme.orgId, email }),
    });
    expect(login.status).toBe(403);
    expect(login.body).toMatchObject({ code: "NO_TENANT" });
    expect((await asAdmin("DELETE", `/invitations/${created.id}`)).status).toBe(404);
  });

  it("convite de outro tenant → 404", async () => {
    const other = await t.db.withTenant(globex.id, (tx) =>
      identityRepo.insertInvitation(tx, {
        id: uuidv7(),
        tenantId: globex.id,
        email: "hugo@globex.com",
        roles: [{ roleKey: "auditor" }],
        invitedBy: null,
        expiresAt: new Date(Date.now() + DAY),
      }),
    );
    expect((await asAdmin("DELETE", `/invitations/${other.id}`)).status).toBe(404);
  });
});

describe("convite do Platform Admin (invited_by nulo)", () => {
  it("ao aceitar, a atribuição é criada pelo próprio usuário", async () => {
    const email = "iris@acme.com";
    await t.db.withTenant(acme.id, (tx) =>
      identityRepo.insertInvitation(tx, {
        id: uuidv7(),
        tenantId: acme.id,
        email,
        roles: [{ roleKey: "tenant_admin" }],
        invitedBy: null,
        expiresAt: new Date(Date.now() + DAY),
      }),
    );
    const res = await call(t.baseUrl, "GET", "/me", {
      token: sessionToken({ organizationId: acme.orgId, email }),
    });
    expect(res.status).toBe(200);
    expect(meSchema.parse(res.body).permissions).toContainEqual({
      permission: "users.manage",
      projectId: null,
    });
  });
});
