// T13: state do OAuth no Redis, trava do adapter fake de integrações, configuração e vault com o banco.
import { createHash, randomBytes } from "node:crypto";
import { createDbClient, integrationsRepo, type DbClient } from "@issue-pilot/db";
import { CredentialVault, LocalMasterKeyProvider } from "@issue-pilot/integrations";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

import {
  bindingMatches,
  isAccountLinkState,
  OAuthStateStore,
  stateBindingOf,
} from "../src/modules/integrations/oauth-state.store.js";
import { seedTenant } from "./helpers.js";

const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", { lazyConnect: true });
afterAll(() => redis.disconnect());

const payload = {
  tenantId: "0190a000-0000-7000-8000-00000000000a",
  userId: "u-1",
  provider: "jira" as const,
};

describe("OAuthStateStore", () => {
  const store = new OAuthStateStore(redis);

  it("state é aleatório e vale uma única vez", async () => {
    const { state } = await store.create(payload);
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await store.create(payload)).state).not.toBe(state);
    expect(await store.consume(state, "jira")).toEqual({ ok: true, payload });
    expect(await store.consume(state, "jira")).toEqual({ ok: false, reason: "unknown" });
  });

  it("devolve o stateBinding (SHA-256 do state em base64url) para o cookie do navegador", async () => {
    const { state, stateBinding } = await store.create(payload);
    expect(stateBinding).toBe(createHash("sha256").update(state).digest("base64url"));
    expect(stateBindingOf(state)).toBe(stateBinding);
    expect(bindingMatches(state, stateBinding)).toBe(true);
    expect(bindingMatches(state, stateBindingOf("outro"))).toBe(false);
    expect(bindingMatches(state, undefined)).toBe(false);
    expect(bindingMatches(state, "curto")).toBe(false);
    await store.consume(state, "jira");
  });

  it("dois callbacks simultâneos com o mesmo state: só um passa", async () => {
    const { state } = await store.create(payload);
    const results = await Promise.all([store.consume(state, "jira"), store.consume(state, "jira")]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("desconhecido, malformado e de outro fornecedor são recusados com o motivo", async () => {
    expect(await store.consume(randomBytes(32).toString("base64url"), "jira")).toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(await store.consume("x", "jira")).toEqual({ ok: false, reason: "malformed" });
    expect(await store.consume("../../etc", "jira")).toEqual({ ok: false, reason: "malformed" });
    const { state } = await store.create(payload);
    expect(await store.consume(state, "github")).toEqual({
      ok: false,
      reason: "other_provider",
      stateProvider: "jira",
    });
    // Consumido pela tentativa errada: também não serve mais para o fornecedor certo.
    expect(await store.consume(state, "jira")).toEqual({ ok: false, reason: "unknown" });
  });

  it("propósito do vínculo da conta (feature 016): volta no payload e marca o state com o prefixo", async () => {
    const link = { ...payload, purpose: "account_link" as const };
    const { state } = await store.create(link);
    expect(state).toMatch(/^link-[A-Za-z0-9_-]{43}$/);
    expect(isAccountLinkState(state)).toBe(true);
    expect(await store.consume(state, "jira")).toEqual({ ok: true, payload: link });
    expect(await store.consume(state, "jira")).toEqual({ ok: false, reason: "unknown" });

    // Sem propósito (conexão do tenant, inclusive states emitidos antes da 016).
    const connection = await store.create(payload);
    expect(isAccountLinkState(connection.state)).toBe(false);
    expect(await store.consume(connection.state, "jira")).toEqual({ ok: true, payload });
    // 43 caracteres que por acaso começam com o prefixo são um state de conexão.
    expect(isAccountLinkState("link-".padEnd(43, "a"))).toBe(false);
    expect(isAccountLinkState(undefined)).toBe(false);
  });

  it("propósito desconhecido é recusado", async () => {
    const state = randomBytes(32).toString("base64url");
    await redis.set(`oauth-state:${state}`, JSON.stringify({ ...payload, purpose: "outro" }));
    expect(await store.consume(state, "jira")).toEqual({ ok: false, reason: "unknown" });
  });

  it("expirado é recusado", async () => {
    const shortLived = new OAuthStateStore(redis, 1);
    const { state } = await shortLived.create(payload);
    expect(await redis.ttl(`oauth-state:${state}`)).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(await shortLived.consume(state, "jira")).toEqual({ ok: false, reason: "unknown" });
  });

  it("TTL padrão de 10 minutos", async () => {
    const { state } = await store.create(payload);
    const ttl = await redis.ttl(`oauth-state:${state}`);
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);
    await store.consume(state, "jira");
  });
});

describe("a API recusa subir com INTEGRATIONS_PROVIDER=fake fora de NODE_ENV=test", () => {
  it("NODE_ENV=development", async () => {
    const previous = { ...process.env };
    process.env.NODE_ENV = "development";
    process.env.INTEGRATIONS_PROVIDER = "fake";
    // Isola a trava de integrações da trava de identidade.
    process.env.IDENTITY_PROVIDER = "workos";
    try {
      await expect(createApp({ logger: false })).rejects.toThrow(
        "INTEGRATIONS_PROVIDER=fake só é permitido com NODE_ENV=test.",
      );
    } finally {
      process.env.NODE_ENV = previous.NODE_ENV;
      process.env.INTEGRATIONS_PROVIDER = previous.INTEGRATIONS_PROVIDER;
      process.env.IDENTITY_PROVIDER = previous.IDENTITY_PROVIDER;
    }
  });
});

describe("loadConfig", () => {
  const base = { DATABASE_URL: "postgresql://x" };

  it("WEBHOOK_BASE_URL tem padrão API_URL; barras finais saem", () => {
    expect(loadConfig({ ...base, API_URL: "https://exemplo.test/api/" }).webhookBaseUrl).toBe(
      "https://exemplo.test/api",
    );
    expect(
      loadConfig({ ...base, WEBHOOK_BASE_URL: "https://tunel.test/api/" }).webhookBaseUrl,
    ).toBe("https://tunel.test/api");
  });

  it("chave-mestra: local por padrão, aws com KMS_KEY_ID; valor desconhecido recusado", () => {
    expect(loadConfig({ ...base, LOCAL_MASTER_KEY: "k" }).masterKey).toEqual({
      provider: "local",
      localMasterKey: "k",
    });
    expect(
      loadConfig({ ...base, KMS_PROVIDER: "aws", KMS_KEY_ID: "alias/x", AWS_REGION: "us-east-1" })
        .masterKey,
    ).toEqual({ provider: "aws", keyId: "alias/x", region: "us-east-1" });
    expect(() => loadConfig({ ...base, KMS_PROVIDER: "vault" })).toThrow(/KMS_PROVIDER/);
  });

  it("PLUGIN_MIN_VERSION (feature 008): padrão 0.1.0; formato inválido impede a subida", () => {
    expect(loadConfig(base).pluginMinVersion).toBe("0.1.0");
    expect(loadConfig({ ...base, PLUGIN_MIN_VERSION: "1.2.3" }).pluginMinVersion).toBe("1.2.3");
    expect(() => loadConfig({ ...base, PLUGIN_MIN_VERSION: "1.2" })).toThrow(/PLUGIN_MIN_VERSION/);
  });
});

describe("vault com tenant_data_keys", () => {
  let db: DbClient;
  beforeAll(() => {
    db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
  });
  afterAll(() => db.close());

  it("cifra no tenant, reaproveita a chave de dados e não abre em outro tenant", async () => {
    const vault = new CredentialVault(
      new LocalMasterKeyProvider(randomBytes(32).toString("base64")),
    );
    const [a, b] = await Promise.all([
      seedTenant(db, { name: "Vault A" }),
      seedTenant(db, { name: "Vault B" }),
    ]);
    const sealed = await db.withTenant(a.id, (tx) =>
      vault.seal(integrationsRepo.tenantDataKeyStore(tx), a.id, { accessToken: "at" }),
    );
    const again = await db.withTenant(a.id, (tx) =>
      vault.seal(integrationsRepo.tenantDataKeyStore(tx), a.id, { accessToken: "at-2" }),
    );
    expect(
      await db.withTenant(a.id, (tx) =>
        vault.open(integrationsRepo.tenantDataKeyStore(tx), a.id, sealed),
      ),
    ).toEqual({ accessToken: "at" });
    expect(
      await db.withTenant(a.id, (tx) =>
        vault.open(integrationsRepo.tenantDataKeyStore(tx), a.id, again),
      ),
    ).toEqual({ accessToken: "at-2" });
    // No tenant B não há chave de dados de A (RLS) e o blob tem o tenant A como dado autenticado.
    await expect(
      db.withTenant(b.id, (tx) =>
        vault.open(integrationsRepo.tenantDataKeyStore(tx), a.id, sealed),
      ),
    ).rejects.toThrow();
  });
});
