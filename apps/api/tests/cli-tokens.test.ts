// Tokens de CLI: listar e revogar (feature 007). "Meus dispositivos" no console e a ação "Dispositivos" de
// Usuários e papéis usam estas rotas.
import { cliTokenListSchema, type CliToken } from "@issue-pilot/contracts";
import { eventsRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  issueCliToken,
  seedTenant,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

describe("tokens de CLI: listar e revogar", () => {
  let t: TestApp;
  let acme: SeededTenant;
  let globex: SeededTenant;

  beforeAll(async () => {
    t = await createTestApp();
    acme = await seedTenant(t.db, {
      name: "Acme",
      users: {
        admin: { roles: [{ roleKey: "tenant_admin" }] },
        ana: { roles: [{ roleKey: "developer" }] },
        bia: { roles: [{ roleKey: "developer" }] },
        carla: { roles: [{ roleKey: "developer" }] },
      },
    });
    globex = await seedTenant(t.db, {
      name: "Globex",
      users: { admin: { roles: [{ roleKey: "tenant_admin" }] } },
    });
  });
  afterAll(() => t.close());

  const list = (token: string, query = "") =>
    call<{ data: CliToken[] }>(t.baseUrl, "GET", `/cli/tokens${query}`, { token });
  const revoke = (token: string, id: string, headers?: Record<string, string>) =>
    call(t.baseUrl, "DELETE", `/cli/tokens/${id}`, { token, headers });
  const revokedEvents = async (tenantId: string, tokenId: string) =>
    (
      await t.db.withTenant(tenantId, (tx) => eventsRepo.listEventsByType(tx, "cli_token.revoked"))
    ).filter((event) => event.payload.cliTokenId === tokenId);

  it("lista os meus tokens ativos, do mais recente para o mais antigo, sem o valor", async () => {
    const session = acme.users.ana!.token;
    const first = await issueCliToken(t.baseUrl, session, { clientLabel: "notebook-ana" });
    const second = await issueCliToken(t.baseUrl, session, { clientLabel: "desktop-ana" });
    await issueCliToken(t.baseUrl, acme.users.bia!.token, { clientLabel: "notebook-bia" });

    const res = await list(session);
    expect(res.status).toBe(200);
    expect(cliTokenListSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.data.map((token) => token.id)).toEqual([second.id, first.id]);
    expect(res.body.data[0]).toEqual({
      id: second.id,
      label: "desktop-ana",
      pluginVersion: "0.1.0",
      lastUsedAt: null,
      createdAt: second.createdAt,
      expiresAt: second.expiresAt,
      revokedAt: null,
    });
    expect(JSON.stringify(res.body)).not.toContain("ipcli_");

    // O próprio token de CLI também lista (mesmas rotas do console).
    const viaCli = await list(first.token);
    expect(viaCli.body.data.map((token) => token.id)).toEqual([second.id, first.id]);
    // `userId` igual ao próprio não exige permissão.
    const own = await list(session, `?userId=${acme.users.ana!.id}`);
    expect(own.body.data.map((token) => token.id)).toEqual([second.id, first.id]);
  });

  it("tokens de outra pessoa: só com users.manage; outro tenant ou inexistente, 404", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.carla!.token, {
      clientLabel: "notebook-carla",
    });
    const query = `?userId=${acme.users.carla!.id}`;

    const denied = await list(acme.users.ana!.token, query);
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ code: "FORBIDDEN" });

    const allowed = await list(acme.users.admin!.token, query);
    expect(allowed.status).toBe(200);
    expect(allowed.body.data.map((token) => token.id)).toEqual([issued.id]);

    expect((await list(globex.users.admin!.token, query)).status).toBe(404);
    expect((await list(acme.users.admin!.token, `?userId=${uuidv7()}`)).status).toBe(404);
    expect((await list(acme.users.admin!.token, "?userId=carla")).status).toBe(400);
    expect((await list("")).status).toBe(401);
  });

  it("revogo o meu token: 204, o token para de valer, some da lista e o evento é gravado", async () => {
    const session = acme.users.bia!.token;
    const issued = await issueCliToken(t.baseUrl, session);
    expect((await revoke(session, issued.id)).status).toBe(204);

    const blocked = await call(t.baseUrl, "GET", "/me", { token: issued.token });
    expect(blocked.status).toBe(401);
    expect(blocked.body).toMatchObject({ code: "TOKEN_REVOKED" });
    expect((await list(session)).body.data.map((token) => token.id)).not.toContain(issued.id);

    const events = await revokedEvents(acme.id, issued.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: "user",
      actorId: acme.users.bia!.id,
      payload: { cliTokenId: issued.id, reason: "self" },
    });

    // Revogar de novo: 204, sem evento novo.
    expect((await revoke(session, issued.id)).status).toBe(204);
    expect(await revokedEvents(acme.id, issued.id)).toHaveLength(1);
  });

  it("o token de CLI revoga a si mesmo", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.bia!.token);
    expect((await revoke(issued.token, issued.id)).status).toBe(204);
    expect((await call(t.baseUrl, "GET", "/me", { token: issued.token })).status).toBe(401);
  });

  it("token de outra pessoa: 403 sem users.manage; com ela, 204 e reason admin", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    const denied = await revoke(acme.users.bia!.token, issued.id);
    expect(denied.status).toBe(403);
    expect((await call(t.baseUrl, "GET", "/me", { token: issued.token })).status).toBe(200);
    expect(await revokedEvents(acme.id, issued.id)).toHaveLength(0);

    expect((await revoke(acme.users.admin!.token, issued.id)).status).toBe(204);
    expect((await call(t.baseUrl, "GET", "/me", { token: issued.token })).status).toBe(401);
    const events = await revokedEvents(acme.id, issued.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: "user",
      actorId: acme.users.admin!.id,
      payload: { cliTokenId: issued.id, reason: "admin" },
    });
  });

  it("token de outro tenant, inexistente ou com id inválido", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    expect((await revoke(globex.users.admin!.token, issued.id)).status).toBe(404);
    expect((await call(t.baseUrl, "GET", "/me", { token: issued.token })).status).toBe(200);
    expect((await revoke(acme.users.admin!.token, uuidv7())).status).toBe(404);
    // Id de rota que não é uuid: 404, como recurso inexistente (convenção do `uuidParam`).
    expect((await revoke(acme.users.admin!.token, "meu-token")).status).toBe(404);
    expect((await revoke("", issued.id)).status).toBe(401);
  });

  it("revogação pedida por um agente do plugin: o evento grava o agente e o dev", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    const res = await revoke(issued.token, issued.id, { "X-Issue-Pilot-Agent": "pr-writer" });
    expect(res.status).toBe(204);
    const [event] = await revokedEvents(acme.id, issued.id);
    expect(event).toMatchObject({
      actorType: "agent",
      actorId: "pr-writer",
      onBehalfOfUserId: acme.users.ana!.id,
      payload: { cliTokenId: issued.id, reason: "self" },
    });
  });
});
