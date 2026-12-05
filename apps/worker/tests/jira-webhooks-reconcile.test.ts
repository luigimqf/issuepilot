// T18: job diário `jira.webhooks.reconcile` (feature 003): refaz o webhook do Jira que ficou diferente dos
// projetos mapeados (sincronização da API que falhou depois do commit).
import { randomBytes } from "node:crypto";
import {
  createDbClient,
  enterTenant,
  identityRepo,
  integrationsRepo,
  projectsRepo,
  type DbClient,
} from "@issue-pilot/db";
import {
  createIntegrationProviders,
  CredentialVault,
  IntegrationError,
  LocalMasterKeyProvider,
  toJiraCredentials,
  type IntegrationProviders,
  type IssueTrackerProvider,
} from "@issue-pilot/integrations";
import { Redis } from "ioredis";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { reconcileJiraWebhooks } from "../src/integrations/jira-webhooks-reconcile.js";

let db: DbClient;
let providers: IntegrationProviders;
let redis: Redis;
const vault = new CredentialVault(new LocalMasterKeyProvider(randomBytes(32).toString("base64")));
const WEBHOOK_BASE_URL = "https://exemplo.test/api";

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
  providers = createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" });
  redis = new Redis(process.env.REDIS_URL!);
});
afterAll(async () => {
  await db.close();
  await redis.quit();
});

interface Seeded {
  tenantId: string;
  integrationId: string;
}

/** Só as integrações deste teste (o banco local guarda as de outras execuções). */
const depsFor = (mine: Seeded[]) => ({
  db: { ...db, listConnectedJiraIntegrations: async () => mine } as DbClient,
  providers,
  vault,
  redis,
  webhookBaseUrl: WEBHOOK_BASE_URL,
});

/** Tenant com Jira conectado, projetos com chave e o webhook gravado como `webhook` diz. */
async function seed(options: {
  keys: string[];
  webhook: { jql: string | null; registered: boolean };
  status?: "connected" | "error";
}): Promise<Seeded> {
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
  const { tokens, sites } = await fake.issueTrackerAuth.exchangeCode("fake-ok");
  const site = sites[0]!;
  const ids = options.webhook.registered
    ? (
        await fake.issueTracker
          .create({ siteId: site.id, accessToken: "fake-access:ok:1" })
          .registerWebhook({
            url: `${WEBHOOK_BASE_URL}/webhooks/jira/${integrationId}`,
            filter: options.webhook.jql ?? "project IN (X)",
          })
      ).ids
    : [];
  await db.withTenant(tenantId, async (tx) => {
    for (const [i, key] of options.keys.entries()) {
      await projectsRepo.insertProject(tx, {
        id: uuidv7(),
        tenantId,
        name: `Projeto ${key}`,
        issueTrackerProjectKey: key,
        createdAt: new Date(Date.UTC(2026, 0, i + 1)),
      });
    }
    await integrationsRepo.upsertConnectedIntegration(tx, {
      id: integrationId,
      tenantId,
      kind: "issue_tracker",
      provider: "jira",
      status: options.status ?? "connected",
      externalAccount: site.url,
      externalAccountId: site.id,
      grantedScopes: tokens.scopes,
      encryptedCredentials: await vault.seal(
        integrationsRepo.tenantDataKeyStore(tx),
        tenantId,
        toJiraCredentials(tokens),
      ),
      connectedBy: userId,
    });
    await integrationsRepo.updateIntegration(tx, integrationId, {
      webhookExternalIds: ids,
      webhookJql: options.webhook.jql,
    });
  });
  return { tenantId, integrationId };
}

const integration = (s: Seeded) =>
  db.withTenant(
    s.tenantId,
    async (tx) => (await integrationsRepo.findIntegration(tx, s.integrationId))!,
  );

describe("jira.webhooks.reconcile", () => {
  it("filtro diferente ou webhook ausente com projeto mapeado → registra o filtro atual", async () => {
    const stale = await seed({
      keys: ["PAG", "CRM"],
      webhook: { jql: "project IN (PAG)", registered: true },
    });
    const missing = await seed({ keys: ["CHK"], webhook: { jql: null, registered: false } });

    const outcomes = await reconcileJiraWebhooks(depsFor([stale, missing]));
    expect(outcomes).toEqual([
      { ...stale, result: "registered" },
      { ...missing, result: "registered" },
    ]);
    expect(await integration(stale)).toMatchObject({ webhookJql: "project IN (PAG, CRM)" });
    const fixed = await integration(missing);
    expect(fixed.webhookJql).toBe("project IN (CHK)");
    expect(fixed.webhookExternalIds).toHaveLength(1);
    const hook = providers.fake!.state.webhooks.find((w) => w.id === fixed.webhookExternalIds[0]);
    expect(hook?.url).toBe(`${WEBHOOK_BASE_URL}/webhooks/jira/${missing.integrationId}`);
  });

  it("filtro igual não chama o Jira; integração com erro é ignorada", async () => {
    const same = await seed({
      keys: ["PAG"],
      webhook: { jql: "project IN (PAG)", registered: true },
    });
    const broken = await seed({
      keys: ["PAG"],
      webhook: { jql: null, registered: false },
      status: "error",
    });
    const create = vi.spyOn(providers.issueTracker, "create");
    try {
      const outcomes = await reconcileJiraWebhooks(depsFor([same, broken]));
      expect(outcomes).toEqual([
        { ...same, result: "none" },
        { ...broken, result: "skipped" },
      ]);
      expect(create).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
    }
  });

  it("falha numa integração não interrompe as outras", async () => {
    const failing = await seed({ keys: ["PAG"], webhook: { jql: null, registered: false } });
    const ok = await seed({ keys: ["CRM"], webhook: { jql: null, registered: false } });
    const original = providers.issueTracker.create;
    const spy = vi.spyOn(providers.issueTracker, "create").mockImplementationOnce((connection) => {
      const tracker: IssueTrackerProvider = original(connection);
      tracker.registerWebhook = async () => {
        throw new IntegrationError("unavailable", "Jira fora do ar.");
      };
      return tracker;
    });
    const unexpected = vi.fn();
    try {
      const outcomes = await reconcileJiraWebhooks(depsFor([failing, ok]), unexpected);
      expect(outcomes).toEqual([
        { ...failing, result: "error", code: "unavailable" },
        { ...ok, result: "registered" },
      ]);
      expect(unexpected).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect((await integration(failing)).webhookJql).toBeNull();
    expect((await integration(ok)).webhookJql).toBe("project IN (CRM)");
  });
});
