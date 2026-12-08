// Device flow do CLI (feature 007, RFC 8628): iniciar, confirmar no console e trocar o código pelo token.
// Postgres e Redis reais; a sessão do console é a do adapter fake de identidade.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  cliTokenIssuedSchema,
  deviceAuthorizationPreviewSchema,
  deviceAuthorizationSchema,
  USER_CODE_PATTERN,
  type CliTokenIssued,
  type DeviceAuthorization,
  type DeviceAuthorizationPreview,
} from "@issue-pilot/contracts";
import { cliTokensRepo, eventsRepo } from "@issue-pilot/db";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppConfig } from "../src/config.js";
import { APP_CONFIG } from "../src/infra/tokens.js";
import { call, createTestApp, seedTenant, type SeededTenant, type TestApp } from "./helpers.js";

const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
  lazyConnect: true,
  maxRetriesPerRequest: 2,
});
afterAll(() => redis.disconnect());

const sha256 = (value: string) => createHash("sha256").update(value).digest();

async function start(t: TestApp, clientLabel = "notebook-ana"): Promise<DeviceAuthorization> {
  const res = await call<DeviceAuthorization>(t.baseUrl, "POST", "/cli/device-authorizations", {
    body: { clientLabel, pluginVersion: "0.1.0" },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

const approve = (t: TestApp, userCode: string, token: string, body: unknown = {}) =>
  call(t.baseUrl, "POST", `/cli/device-authorizations/${userCode}/approve`, { token, body });

const preview = (t: TestApp, userCode: string, token?: string) =>
  call<DeviceAuthorizationPreview>(t.baseUrl, "GET", `/cli/device-authorizations/${userCode}`, {
    token,
  });

const exchange = (t: TestApp, deviceCode: string) =>
  call<CliTokenIssued>(t.baseUrl, "POST", "/cli/tokens", { body: { deviceCode } });

describe("device flow", () => {
  let t: TestApp;
  let config: AppConfig;
  let acme: SeededTenant;
  let globex: SeededTenant;
  let initech: SeededTenant;

  beforeAll(async () => {
    t = await createTestApp();
    config = t.app.get<AppConfig>(APP_CONFIG);
    acme = await seedTenant(t.db, {
      name: "Acme",
      users: {
        ana: { roles: [{ roleKey: "developer" }] },
        bia: { roles: [{ roleKey: "developer" }] },
      },
    });
    // Ana é a mesma pessoa (mesmo id no provedor de identidade) em Acme e Globex.
    globex = await seedTenant(t.db, {
      name: "Globex",
      users: {
        ana: { roles: [{ roleKey: "developer" }], workosUserId: acme.users.ana!.workosUserId },
      },
    });
    initech = await seedTenant(t.db, {
      name: "Initech",
      users: { carla: { roles: [{ roleKey: "developer" }] } },
    });
  });
  afterAll(() => t.close());

  it("inicia sem autenticação e devolve os códigos e o endereço de ativação", async () => {
    const started = await start(t);
    expect(deviceAuthorizationSchema.safeParse(started).success).toBe(true);
    expect(started.userCode).toMatch(new RegExp(USER_CODE_PATTERN));
    expect(started.deviceCode.length).toBeGreaterThanOrEqual(40);
    expect(started.verificationUri).toBe(`${config.appUrl}/cli/ativar`);
    expect(started.verificationUriComplete).toBe(
      `${config.appUrl}/cli/ativar?code=${started.userCode}`,
    );
    expect(started.expiresIn).toBe(600);
    expect(started.interval).toBe(config.cli.pollIntervalSeconds);
  });

  it("valida o corpo do início", async () => {
    const res = await call(t.baseUrl, "POST", "/cli/device-authorizations", {
      body: { clientLabel: "", pluginVersion: "0.1.0" },
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("o Redis guarda o hash do deviceCode, nunca o código", async () => {
    const started = await start(t);
    const deviceKey = `cli:device:${sha256(started.deviceCode).toString("hex")}`;
    const stored = await redis.get(deviceKey);
    expect(stored).toBeTruthy();
    expect(stored).not.toContain(started.deviceCode);
    expect(await redis.get(`cli:usercode:${started.userCode}`)).toBe(
      sha256(started.deviceCode).toString("hex"),
    );
    const ttl = await redis.ttl(deviceKey);
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);
  });

  it("antes da confirmação, a troca responde AUTHORIZATION_PENDING", async () => {
    const started = await start(t);
    const res = await exchange(t, started.deviceCode);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "AUTHORIZATION_PENDING" });
  });

  it("a prévia exige sessão e mostra a máquina e a empresa do usuário", async () => {
    const started = await start(t, "notebook-bia");
    expect((await preview(t, started.userCode)).status).toBe(401);

    const res = await preview(t, started.userCode, acme.users.bia!.token);
    expect(res.status).toBe(200);
    expect(deviceAuthorizationPreviewSchema.safeParse(res.body).success).toBe(true);
    expect(res.body).toMatchObject({
      userCode: started.userCode,
      clientLabel: "notebook-bia",
      pluginVersion: "0.1.0",
      tenants: [{ id: acme.id, name: "Acme", current: true }],
    });
    const remaining = new Date(res.body.expiresAt).getTime() - Date.now();
    expect(remaining).toBeGreaterThan(590_000);
    expect(remaining).toBeLessThanOrEqual(600_000);
  });

  it("quem está em duas empresas vê as duas, com a da sessão marcada", async () => {
    const started = await start(t);
    const res = await preview(t, started.userCode, globex.users.ana!.token);
    expect(res.status).toBe(200);
    expect(res.body.tenants).toEqual([
      { id: acme.id, name: "Acme", current: false },
      { id: globex.id, name: "Globex", current: true },
    ]);
  });

  it("código desconhecido ou fora do formato: 404 com o texto da spec", async () => {
    for (const code of ["ZZZZ-0000", "abc", "ZZZZ-00000"]) {
      for (const res of [
        await preview(t, code, acme.users.ana!.token),
        await approve(t, code, acme.users.ana!.token),
      ]) {
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ code: "NOT_FOUND", message: "Código inválido ou expirado." });
      }
    }
  });

  it("confirmar e trocar: token emitido uma vez, só o hash no banco e evento na auditoria", async () => {
    const started = await start(t, "notebook-ana");
    const ana = acme.users.ana!;
    expect((await approve(t, started.userCode, ana.token)).status).toBe(204);

    const issued = await exchange(t, started.deviceCode);
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    expect(cliTokenIssuedSchema.safeParse(issued.body).success).toBe(true);
    expect(issued.body.token).toMatch(/^ipcli_[A-Za-z0-9_-]{43}$/);
    expect(issued.body).toMatchObject({
      label: "notebook-ana",
      pluginVersion: "0.1.0",
      lastUsedAt: null,
      revokedAt: null,
      tenant: { id: acme.id, name: "Acme" },
      user: { id: ana.id, email: ana.email },
    });
    const validity = new Date(issued.body.expiresAt).getTime() - Date.now();
    expect(Math.round(validity / 86_400_000)).toBe(90);

    const { row, events } = await t.db.withTenant(acme.id, async (tx) => ({
      row: await cliTokensRepo.findById(tx, issued.body.id),
      events: await eventsRepo.listEventsByType(tx, "cli_token.issued"),
    }));
    expect(row?.tokenHash.equals(sha256(issued.body.token))).toBe(true);
    expect(JSON.stringify(row)).not.toContain(issued.body.token);
    const event = events.find((e) => e.payload.cliTokenId === issued.body.id);
    expect(event).toMatchObject({
      actorType: "user",
      actorId: ana.id,
      payload: { cliTokenId: issued.body.id },
    });
    expect(JSON.stringify(event?.payload)).not.toContain("notebook-ana");

    // O código é consumido na troca.
    const again = await exchange(t, started.deviceCode);
    expect(again.status).toBe(400);
    expect(again.body).toMatchObject({ code: "EXPIRED_TOKEN" });
    expect(await redis.exists(`cli:usercode:${started.userCode}`)).toBe(0);
  });

  it("deviceCode desconhecido: EXPIRED_TOKEN com o texto da spec", async () => {
    const res = await exchange(t, "nao-existe");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: "EXPIRED_TOKEN",
      message: "O código expirou. Rode /issue-pilot:login de novo.",
    });
  });

  it("deviceCode vazio ou maior que 128 caracteres: 400", async () => {
    for (const deviceCode of ["", "x".repeat(129)]) {
      const res = await exchange(t, deviceCode);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "VALIDATION_ERROR" });
    }
  });

  it("com tenantId, o token fica ligado à empresa escolhida e ao usuário de lá", async () => {
    const started = await start(t);
    // Sessão de Acme, escolhendo Globex.
    const approved = await approve(t, started.userCode, acme.users.ana!.token, {
      tenantId: globex.id,
    });
    expect(approved.status).toBe(204);
    const issued = await exchange(t, started.deviceCode);
    expect(issued.status).toBe(201);
    expect(issued.body.tenant.id).toBe(globex.id);
    expect(issued.body.user.id).toBe(globex.users.ana!.id);
    const inAcme = await t.db.withTenant(acme.id, (tx) =>
      cliTokensRepo.findById(tx, issued.body.id),
    );
    expect(inAcme).toBeNull();
  });

  it("empresa em que a pessoa não está: 403 e o código continua pendente", async () => {
    const started = await start(t);
    const res = await approve(t, started.userCode, acme.users.ana!.token, { tenantId: initech.id });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      code: "FORBIDDEN",
      message: "Você não pode conectar este terminal a essa empresa.",
    });
    expect((await exchange(t, started.deviceCode)).body).toMatchObject({
      code: "AUTHORIZATION_PENDING",
    });
  });

  it("tenantId inválido: 400", async () => {
    const started = await start(t);
    const res = await approve(t, started.userCode, acme.users.ana!.token, { tenantId: "acme" });
    expect(res.status).toBe(400);
  });

  it("código já confirmado: 410 na prévia e na segunda confirmação, sem trocar quem confirmou", async () => {
    const started = await start(t);
    expect((await approve(t, started.userCode, acme.users.ana!.token)).status).toBe(204);
    const second = await approve(t, started.userCode, acme.users.bia!.token);
    expect(second.status).toBe(410);
    expect(second.body).toMatchObject({ message: "Este código já foi confirmado." });
    expect((await preview(t, started.userCode, acme.users.bia!.token)).status).toBe(410);
    const issued = await exchange(t, started.deviceCode);
    expect(issued.body.user.id).toBe(acme.users.ana!.id);
  });

  it("usuário desativado entre a confirmação e a troca: nenhum token", async () => {
    const temp = await seedTenant(t.db, {
      name: "Temp",
      users: {
        admin: { roles: [{ roleKey: "tenant_admin" }] },
        dev: { roles: [{ roleKey: "developer" }] },
      },
    });
    const started = await start(t);
    expect((await approve(t, started.userCode, temp.users.dev!.token)).status).toBe(204);
    const off = await call(t.baseUrl, "PATCH", `/users/${temp.users.dev!.id}`, {
      token: temp.users.admin!.token,
      body: { status: "deactivated" },
    });
    expect(off.status).toBe(200);
    const res = await exchange(t, started.deviceCode);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "EXPIRED_TOKEN" });
  });
});

describe("device flow: validade, intervalo e limites", () => {
  const apps: TestApp[] = [];
  let acme: SeededTenant;

  async function appWith(change: (config: AppConfig) => AppConfig): Promise<TestApp> {
    const app = await createTestApp({ config: change });
    apps.push(app);
    acme ??= await seedTenant(app.db, {
      name: "Acme",
      users: { ana: { roles: [{ roleKey: "developer" }] } },
    });
    return app;
  }

  afterAll(async () => {
    for (const app of apps) await app.close();
  });

  it("depois do TTL o código some: EXPIRED_TOKEN na troca e 404 no console", async () => {
    const t = await appWith((c) => ({ ...c, cli: { ...c.cli, deviceCodeTtlSeconds: 1 } }));
    const started = await start(t);
    expect(started.expiresIn).toBe(1);
    await sleep(1300);
    const res = await exchange(t, started.deviceCode);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: "EXPIRED_TOKEN",
      message: "O código expirou. Rode /issue-pilot:login de novo.",
    });
    expect((await approve(t, started.userCode, acme.users.ana!.token)).status).toBe(404);
  });

  it("consulta antes do intervalo: SLOW_DOWN", async () => {
    const t = await appWith((c) => ({ ...c, cli: { ...c.cli, pollIntervalSeconds: 5 } }));
    const started = await start(t);
    expect(started.interval).toBe(5);
    expect((await exchange(t, started.deviceCode)).body).toMatchObject({
      code: "AUTHORIZATION_PENDING",
    });
    const hurried = await exchange(t, started.deviceCode);
    expect(hurried.status).toBe(400);
    expect(hurried.body).toMatchObject({ code: "SLOW_DOWN" });
  });

  it("limite por IP: aberturas do fluxo e consultas com código desconhecido", async () => {
    const t = await appWith((c) => ({
      ...c,
      rateLimits: { ...c.rateLimits, deviceFlowPerIpPerMinute: 3 },
    }));
    const valid = await start(t);
    await start(t);
    await start(t);
    const blocked = await fetch(`${t.baseUrl}/cli/device-authorizations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientLabel: "x", pluginVersion: "0.1.0" }),
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await blocked.json()).toMatchObject({ code: "RATE_LIMITED" });

    for (let i = 0; i < 3; i += 1) {
      expect((await exchange(t, `desconhecido-${i}`)).body).toMatchObject({
        code: "EXPIRED_TOKEN",
      });
    }
    expect((await exchange(t, "desconhecido-3")).status).toBe(429);
    // A consulta de um código válido não entra no limite por IP.
    expect((await exchange(t, valid.deviceCode)).body).toMatchObject({
      code: "AUTHORIZATION_PENDING",
    });
  });

  it("limite por usuário nas consultas e confirmações do console", async () => {
    const t = await appWith((c) => ({
      ...c,
      rateLimits: { ...c.rateLimits, deviceApprovalPerUserPerMinute: 2 },
    }));
    const token = acme.users.ana!.token;
    expect((await preview(t, "ZZZZ-0000", token)).status).toBe(404);
    expect((await approve(t, "ZZZZ-0000", token)).status).toBe(404);
    const blocked = await preview(t, "ZZZZ-0000", token);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: "RATE_LIMITED" });
  });
});
