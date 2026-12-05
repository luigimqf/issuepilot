// T21: job diário que renova os webhooks do Jira que vencem em até 7 dias.
import { randomBytes } from "node:crypto";
import {
  createDbClient,
  enterTenant,
  eventsRepo,
  identityRepo,
  integrationsRepo,
  type DbClient,
} from "@issue-pilot/db";
import {
  createIntegrationProviders,
  CredentialVault,
  IntegrationError,
  LocalMasterKeyProvider,
  toJiraCredentials,
  withJiraWebhookLock,
  type IntegrationProviders,
} from "@issue-pilot/integrations";
import { Redis } from "ioredis";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { refreshDueJiraWebhooks } from "../src/integrations/jira-webhooks-refresh.js";

const DAY = 24 * 60 * 60 * 1000;
let db: DbClient;
let providers: IntegrationProviders;
let redis: Redis;
// Chave própria do teste: integrações de outras execuções (outra chave) caem em "unexpected" e são ignoradas.
const vault = new CredentialVault(new LocalMasterKeyProvider(randomBytes(32).toString("base64")));

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
  providers = createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" });
  redis = new Redis(process.env.REDIS_URL!);
});
afterAll(async () => {
  await db.close();
  await redis.quit();
});

/** Dependências do job (a trava do webhook usa o Redis real, como a API). */
const deps = () => ({ db, providers, vault, redis });

/** Tenant + usuário + Jira conectado com um webhook que vence em `days` dias. */
async function seedJira(days: number, scenario = "ok") {
  const tenantId = uuidv7();
  const userId = uuidv7();
  const integrationId = uuidv7();
  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: tenantId,
      name: "Worker",
      slug: `worker-${tenantId.slice(-12)}`,
      workosOrganizationId: `org_${tenantId}`,
    });
    await enterTenant(tx, tenantId);
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `admin@${tenantId}.test`,
      name: "Admin",
    });
  });
  const fake = providers.fake!;
  const { tokens, sites } = await fake.issueTrackerAuth.exchangeCode(`fake-${scenario}`);
  const site = sites[0]!;
  const tracker = fake.issueTracker.create({ siteId: site.id, accessToken: "fake-access:ok:1" });
  const { ids } = await tracker.registerWebhook({
    url: `https://exemplo.test/api/webhooks/jira/${integrationId}`,
    filter: "project IN (PAG)",
  });
  const expiresAt = new Date(Date.now() + days * DAY);
  await db.withTenant(tenantId, async (tx) => {
    await integrationsRepo.upsertConnectedIntegration(tx, {
      id: integrationId,
      tenantId,
      kind: "issue_tracker",
      provider: "jira",
      status: "connected",
      externalAccount: site.url,
      externalAccountId: site.id,
      grantedScopes: tokens.scopes,
      // Token já vencido: o job precisa renovar antes de chamar o Jira.
      encryptedCredentials: await vault.seal(integrationsRepo.tenantDataKeyStore(tx), tenantId, {
        ...toJiraCredentials(tokens),
        expiresAt: new Date(Date.now() - DAY).toISOString(),
      }),
      connectedBy: userId,
    });
    await integrationsRepo.updateIntegration(tx, integrationId, {
      webhookExternalIds: ids,
      webhookJql: "project IN (PAG)",
      webhookExpiresAt: expiresAt,
    });
  });
  return { tenantId, integrationId, expiresAt };
}

const integration = (tenantId: string, id: string) =>
  db.withTenant(tenantId, async (tx) => (await integrationsRepo.findIntegration(tx, id))!);

describe("jira.webhooks.refresh", () => {
  it("vencendo em 3 dias → renovado; em 20 → intocado; token revogado → erro + evento", async () => {
    const soon = await seedJira(3);
    const later = await seedJira(20);
    const revoked = await seedJira(2, "revoked");

    const outcomes = await refreshDueJiraWebhooks(deps());
    const byId = new Map(outcomes.map((o) => [o.integrationId, o]));

    expect(byId.get(soon.integrationId)).toMatchObject({ result: "refreshed" });
    const refreshed = await integration(soon.tenantId, soon.integrationId);
    expect(refreshed.webhookExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
    expect(refreshed.status).toBe("connected");

    expect(byId.has(later.integrationId)).toBe(false);
    expect((await integration(later.tenantId, later.integrationId)).webhookExpiresAt).toEqual(
      later.expiresAt,
    );

    expect(byId.get(revoked.integrationId)).toMatchObject({ result: "error", code: "revoked" });
    expect(await integration(revoked.tenantId, revoked.integrationId)).toMatchObject({
      status: "error",
      lastTestError: "Não foi possível acessar o Jira. Reconecte a integração.",
    });
    const events = await db.withTenant(revoked.tenantId, (tx) =>
      eventsRepo.listEventsByType(tx, "integration.status_changed"),
    );
    expect(events).toEqual([
      expect.objectContaining({
        actorType: "system",
        actorId: "worker:jira.webhooks.refresh",
        payload: expect.objectContaining({
          integrationId: revoked.integrationId,
          from: "connected",
          to: "error",
        }),
      }),
    ]);
  });

  it("o token renovado fica gravado (refresh token rotativo)", async () => {
    const soon = await seedJira(1);
    await refreshDueJiraWebhooks(deps());
    const row = await integration(soon.tenantId, soon.integrationId);
    const credentials = await db.withTenant(soon.tenantId, (tx) =>
      vault.open<{ refreshToken: string }>(
        integrationsRepo.tenantDataKeyStore(tx),
        soon.tenantId,
        row.encryptedCredentials!,
      ),
    );
    expect(credentials.refreshToken).toBe("fake-refresh:ok:2");
  });

  it("segunda falha não grava outro evento", async () => {
    const revoked = await seedJira(2, "revoked");
    await refreshDueJiraWebhooks(deps());
    await refreshDueJiraWebhooks(deps());
    const events = await db.withTenant(revoked.tenantId, (tx) =>
      eventsRepo.listEventsByType(tx, "integration.status_changed"),
    );
    expect(events).toHaveLength(1);
  });

  const disconnect = (tenantId: string, id: string) =>
    db.withTenant(tenantId, (tx) =>
      integrationsRepo.updateIntegration(tx, id, {
        status: "disconnected",
        encryptedCredentials: null,
        webhookExternalIds: [],
      }),
    );

  it("desconectada enquanto o Jira renovava: nada é gravado na integração", async () => {
    const soon = await seedJira(2);
    const create = providers.issueTracker.create;
    const spy = vi.spyOn(providers.issueTracker, "create").mockImplementation((connection) => {
      const tracker = create(connection);
      const refresh = tracker.refreshWebhooks.bind(tracker);
      tracker.refreshWebhooks = async (ids) => {
        const result = await refresh(ids);
        await disconnect(soon.tenantId, soon.integrationId);
        return result;
      };
      return tracker;
    });
    let outcomes;
    try {
      outcomes = await refreshDueJiraWebhooks(deps());
    } finally {
      spy.mockRestore();
    }
    expect(outcomes.find((o) => o.integrationId === soon.integrationId)).toMatchObject({
      result: "skipped",
    });
    expect(await integration(soon.tenantId, soon.integrationId)).toMatchObject({
      status: "disconnected",
      webhookExpiresAt: soon.expiresAt,
    });
  });

  it("credencial recusada depois de desconectada: continua desconectada, sem evento", async () => {
    const soon = await seedJira(2);
    // A desconexão acontece fora da transação da trava do token (que segura a linha com FOR UPDATE).
    const create = providers.issueTracker.create;
    const spy = vi.spyOn(providers.issueTracker, "create").mockImplementation((connection) => {
      const tracker = create(connection);
      tracker.refreshWebhooks = async () => {
        await disconnect(soon.tenantId, soon.integrationId);
        throw new IntegrationError("revoked", "Token recusado (teste).");
      };
      return tracker;
    });
    let outcomes;
    try {
      outcomes = await refreshDueJiraWebhooks(deps());
    } finally {
      spy.mockRestore();
    }
    expect(outcomes.find((o) => o.integrationId === soon.integrationId)).toMatchObject({
      result: "skipped",
    });
    expect((await integration(soon.tenantId, soon.integrationId)).status).toBe("disconnected");
    const events = await db.withTenant(soon.tenantId, (tx) =>
      eventsRepo.listEventsByType(tx, "integration.status_changed"),
    );
    expect(events).toHaveLength(0);
  });

  it("com a trava ocupada por uma sincronização que troca os ids, espera e renova os novos (R4)", async () => {
    const soon = await seedJira(2);
    const oldIds = (await integration(soon.tenantId, soon.integrationId)).webhookExternalIds;
    // Só esta integração na rodada: o job chega nela de imediato.
    vi.spyOn(db, "listJiraWebhooksDueForRefresh").mockResolvedValueOnce([
      { tenantId: soon.tenantId, integrationId: soon.integrationId },
    ]);
    const refreshedIds: string[][] = [];
    const create = providers.issueTracker.create;
    const spy = vi.spyOn(providers.issueTracker, "create").mockImplementation((connection) => {
      const tracker = create(connection);
      const refresh = tracker.refreshWebhooks.bind(tracker);
      tracker.refreshWebhooks = async (ids) => {
        refreshedIds.push(ids);
        return refresh(ids);
      };
      return tracker;
    });

    let job: ReturnType<typeof refreshDueJiraWebhooks> | undefined;
    let newIds: string[] = [];
    try {
      // A sincronização da API segura a trava enquanto apaga os webhooks antigos e registra os novos.
      await withJiraWebhookLock(redis, soon.integrationId, async () => {
        job = refreshDueJiraWebhooks(deps());
        await new Promise((resolve) => setTimeout(resolve, 300));
        const tracker = create({ siteId: "fake-cloud-acme", accessToken: "fake-access:ok:1" });
        await tracker.deleteWebhooks(oldIds);
        newIds = (
          await tracker.registerWebhook({
            url: `https://exemplo.test/api/webhooks/jira/${soon.integrationId}`,
            filter: "project IN (PAG, CRM)",
          })
        ).ids;
        await db.withTenant(soon.tenantId, (tx) =>
          integrationsRepo.updateIntegration(tx, soon.integrationId, {
            webhookExternalIds: newIds,
            webhookJql: "project IN (PAG, CRM)",
          }),
        );
      });
      const outcomes = await job!;
      expect(outcomes).toEqual([
        expect.objectContaining({ integrationId: soon.integrationId, result: "refreshed" }),
      ]);
    } finally {
      spy.mockRestore();
    }
    expect(refreshedIds).toEqual([newIds]);
    const row = await integration(soon.tenantId, soon.integrationId);
    expect(row).toMatchObject({ status: "connected", webhookExternalIds: newIds });
    expect(row.webhookExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
  });
});
