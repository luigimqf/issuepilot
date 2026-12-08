// Autenticação por token de CLI (feature 007): o MCP server usa as mesmas rotas e permissões do console.
import { Controller, Get, Logger } from "@nestjs/common";
import type { Me } from "@issue-pilot/contracts";
import { cliTokensRepo, identityRepo } from "@issue-pilot/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { UserAuth } from "../src/common/guards/auth.types.js";
import { CurrentAuth } from "../src/common/guards/decorators.js";
import {
  call,
  createTestApp,
  issueCliToken,
  PLATFORM_TOKEN,
  seedTenant,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

@Controller("probe-auth")
class ProbeController {
  @Get()
  probe(@CurrentAuth() auth: UserAuth) {
    return { via: auth.via, cliTokenId: auth.cliTokenId ?? null, agent: auth.agent ?? null };
  }
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

afterEach(() => vi.restoreAllMocks());

describe("token de CLI no AuthGuard", () => {
  let t: TestApp;
  let acme: SeededTenant;

  beforeAll(async () => {
    t = await createTestApp({ controllers: [ProbeController] });
    acme = await seedTenant(t.db, {
      name: "Acme",
      projects: ["Pagamentos"],
      users: {
        admin: { roles: [{ roleKey: "tenant_admin" }] },
        ana: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
        bia: { roles: [{ roleKey: "developer" }] },
      },
    });
  });
  afterAll(() => t.close());

  const stored = (id: string) => t.db.withTenant(acme.id, (tx) => cliTokensRepo.findById(tx, id));

  it("o token dá o mesmo /me da sessão do console: usuário, tenant e permissões", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    const viaCli = await call<Me>(t.baseUrl, "GET", "/me", { token: issued.token });
    const viaSession = await call<Me>(t.baseUrl, "GET", "/me", { token: acme.users.ana!.token });
    expect(viaCli.status).toBe(200);
    expect(viaCli.body.user.id).toBe(acme.users.ana!.id);
    expect(viaCli.body.tenant).toEqual(viaSession.body.tenant);
    expect(viaCli.body.permissions).toEqual(viaSession.body.permissions);
    expect(viaCli.body.permissions).toEqual([
      { permission: "pipeline.execute", projectId: acme.projects.Pagamentos },
    ]);
  });

  it("mesmas permissões do console: Developer não lista usuários, Tenant Admin lista", async () => {
    const dev = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    const admin = await issueCliToken(t.baseUrl, acme.users.admin!.token);
    const denied = await call(t.baseUrl, "GET", "/users", { token: dev.token });
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ code: "FORBIDDEN" });
    expect((await call(t.baseUrl, "GET", "/users", { token: admin.token })).status).toBe(200);
  });

  it("a requisição carrega a credencial usada e o id do token", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    const cli = await call(t.baseUrl, "GET", "/probe-auth", { token: issued.token });
    expect(cli.body).toEqual({ via: "cli", cliTokenId: issued.id, agent: null });
    const session = await call(t.baseUrl, "GET", "/probe-auth", { token: acme.users.ana!.token });
    expect(session.body).toEqual({ via: "session", cliTokenId: null, agent: null });
  });

  it("token desconhecido: 401 UNAUTHORIZED", async () => {
    const res = await call(t.baseUrl, "GET", "/me", { token: `ipcli_${"x".repeat(43)}` });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      code: "UNAUTHORIZED",
      message: "Você não está conectado. Rode /issue-pilot:login.",
    });
  });

  it("token revogado: 401 TOKEN_REVOKED", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    await t.db.withTenant(acme.id, (tx) => cliTokensRepo.revoke(tx, issued.id, new Date()));
    const res = await call(t.baseUrl, "GET", "/me", { token: issued.token });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      code: "TOKEN_REVOKED",
      message: "Sua sessão foi encerrada. Rode /issue-pilot:login.",
    });
  });

  it("token vencido: 401 TOKEN_EXPIRED", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    await t.db.withTenant(acme.id, (tx) =>
      cliTokensRepo.touch(tx, issued.id, {
        lastUsedAt: new Date(Date.now() - 91 * DAY),
        expiresAt: new Date(Date.now() - 1000),
      }),
    );
    const res = await call(t.baseUrl, "GET", "/me", { token: issued.token });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      code: "TOKEN_EXPIRED",
      message: "Sua sessão expirou. Rode /issue-pilot:login.",
    });
  });

  it("usuário desativado sem passar pela API: o token não vale", async () => {
    const temp = await seedTenant(t.db, {
      name: "Temp",
      users: { dev: { roles: [{ roleKey: "developer" }] } },
    });
    const issued = await issueCliToken(t.baseUrl, temp.users.dev!.token);
    await t.db.withTenant(temp.id, (tx) =>
      identityRepo.updateUser(tx, temp.users.dev!.id, { status: "deactivated" }),
    );
    const res = await call(t.baseUrl, "GET", "/me", { token: issued.token });
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ code: "TOKEN_REVOKED" });
  });

  it("tenant suspenso: 403 TENANT_SUSPENDED", async () => {
    const temp = await seedTenant(t.db, {
      name: "Suspensa",
      users: { dev: { roles: [{ roleKey: "developer" }] } },
    });
    const issued = await issueCliToken(t.baseUrl, temp.users.dev!.token);
    const suspended = await call(t.baseUrl, "PATCH", `/platform/tenants/${temp.id}`, {
      token: PLATFORM_TOKEN,
      body: { status: "suspended" },
    });
    expect(suspended.status).toBe(200);
    const res = await call(t.baseUrl, "GET", "/me", { token: issued.token });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      code: "TENANT_SUSPENDED",
      message: "O acesso desta empresa está suspenso. Fale com o suporte do issue-pilot.",
    });
  });

  it("renova no primeiro uso e depois no máximo uma vez por hora", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.bia!.token);
    expect((await stored(issued.id))?.lastUsedAt).toBeNull();

    await call(t.baseUrl, "GET", "/me", { token: issued.token });
    const first = await stored(issued.id);
    expect(Date.now() - first!.lastUsedAt!.getTime()).toBeLessThan(10_000);
    expect(Math.round((first!.expiresAt.getTime() - Date.now()) / DAY)).toBe(90);

    await call(t.baseUrl, "GET", "/me", { token: issued.token });
    const second = await stored(issued.id);
    expect(second!.lastUsedAt).toEqual(first!.lastUsedAt);
    expect(second!.expiresAt).toEqual(first!.expiresAt);

    // Último uso há duas horas e validade perto do fim: o uso seguinte renova os dois.
    await t.db.withTenant(acme.id, (tx) =>
      cliTokensRepo.touch(tx, issued.id, {
        lastUsedAt: new Date(Date.now() - 2 * HOUR),
        expiresAt: new Date(Date.now() + DAY),
      }),
    );
    await call(t.baseUrl, "GET", "/me", { token: issued.token });
    const third = await stored(issued.id);
    expect(Date.now() - third!.lastUsedAt!.getTime()).toBeLessThan(10_000);
    expect(Math.round((third!.expiresAt.getTime() - Date.now()) / DAY)).toBe(90);
  });

  it("só a sessão do console confirma um código: token de CLI recebe 403", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    const started = await call<{ userCode: string; deviceCode: string }>(
      t.baseUrl,
      "POST",
      "/cli/device-authorizations",
      { body: { clientLabel: "outra-maquina", pluginVersion: "0.1.0" } },
    );
    const path = `/cli/device-authorizations/${started.body.userCode}`;
    for (const res of [
      await call(t.baseUrl, "GET", path, { token: issued.token }),
      await call(t.baseUrl, "POST", `${path}/approve`, { token: issued.token, body: {} }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        code: "FORBIDDEN",
        message: "Esta ação só pode ser feita no console.",
      });
    }
    const pending = await call(t.baseUrl, "POST", "/cli/tokens", {
      body: { deviceCode: started.body.deviceCode },
    });
    expect(pending.body).toMatchObject({ code: "AUTHORIZATION_PENDING" });
  });

  it("X-Issue-Pilot-Agent: agente do catálogo é aceito; outro valor, 400", async () => {
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    const ok = await call(t.baseUrl, "GET", "/probe-auth", {
      token: issued.token,
      headers: { "X-Issue-Pilot-Agent": "spec-writer" },
    });
    expect(ok.body).toEqual({ via: "cli", cliTokenId: issued.id, agent: "spec-writer" });

    const bad = await call(t.baseUrl, "GET", "/probe-auth", {
      token: issued.token,
      headers: { "X-Issue-Pilot-Agent": "root" },
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({
      code: "VALIDATION_ERROR",
      message: "Agente desconhecido no header X-Issue-Pilot-Agent.",
    });
  });

  it("X-Issue-Pilot-Agent com a sessão do console: ignorado (o ator é o usuário)", async () => {
    const session = await call(t.baseUrl, "GET", "/probe-auth", {
      token: acme.users.ana!.token,
      headers: { "X-Issue-Pilot-Agent": "spec-writer" },
    });
    expect(session.status).toBe(200);
    expect(session.body).toEqual({ via: "session", cliTokenId: null, agent: null });
  });

  it("o valor do token não vai para o log nem para a resposta de erro", async () => {
    const logged: string[] = [];
    for (const level of ["log", "warn", "error", "debug"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
    const issued = await issueCliToken(t.baseUrl, acme.users.ana!.token);
    await t.db.withTenant(acme.id, (tx) => cliTokensRepo.revoke(tx, issued.id, new Date()));
    const secret = `ipcli_${"s".repeat(43)}`;
    const responses = [
      await call(t.baseUrl, "GET", "/me", { token: issued.token }),
      await call(t.baseUrl, "GET", "/me", { token: secret }),
    ];
    const output = `${logged.join("\n")}\n${JSON.stringify(responses)}`;
    expect(output).not.toContain(issued.token);
    expect(output).not.toContain(secret);
  });
});

describe("limite de requisições por token de CLI", () => {
  let t: TestApp;
  let acme: SeededTenant;

  beforeAll(async () => {
    t = await createTestApp({
      config: (c) => ({ ...c, rateLimits: { ...c.rateLimits, perTokenPerMinute: 3 } }),
    });
    acme = await seedTenant(t.db, {
      name: "Acme",
      users: { ana: { roles: [{ roleKey: "developer" }] } },
    });
  });
  afterAll(() => t.close());

  it("acima do limite: 429 com Retry-After; outro token e a sessão do console não são afetados", async () => {
    const session = acme.users.ana!.token;
    const first = await issueCliToken(t.baseUrl, session);
    const second = await issueCliToken(t.baseUrl, session);
    for (let i = 0; i < 3; i += 1) {
      expect((await call(t.baseUrl, "GET", "/tenant", { token: first.token })).status).toBe(200);
    }
    const blocked = await fetch(`${t.baseUrl}/tenant`, {
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await blocked.json()).toMatchObject({ code: "RATE_LIMITED" });

    expect((await call(t.baseUrl, "GET", "/tenant", { token: second.token })).status).toBe(200);
    for (let i = 0; i < 5; i += 1) {
      expect((await call(t.baseUrl, "GET", "/tenant", { token: session })).status).toBe(200);
    }
  });
});
