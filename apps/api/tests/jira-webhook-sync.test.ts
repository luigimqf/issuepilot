// T17: webhook do Jira filtrado pelos projetos mapeados (ADR-0008, RF-005).
import { integrationsRepo, projectsRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import type { IssueTrackerProvider } from "@issue-pilot/integrations";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { JiraWebhookSyncService } from "../src/modules/integrations/jira-webhook-sync.service.js";
import {
  call,
  createTestApp,
  oauthCallback,
  seedTenant,
  startOAuth,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
let sync: JiraWebhookSyncService;
beforeAll(async () => {
  t = await createTestApp();
  sync = t.app.get(JiraWebhookSyncService);
});
afterAll(() => t.close());

const newTenant = () =>
  seedTenant(t.db, { name: "Acme", users: { admin: { roles: [{ roleKey: "tenant_admin" }] } } });

async function addProject(tenant: SeededTenant, name: string, key: string | null, createdAt: Date) {
  await t.db.withTenant(tenant.id, (tx) =>
    projectsRepo.insertProject(tx, {
      id: uuidv7(),
      tenantId: tenant.id,
      name,
      issueTrackerProjectKey: key,
      createdAt,
    }),
  );
}

async function connectJira(tenant: SeededTenant, code = "fake-ok") {
  const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, "jira");
  const back = await oauthCallback(
    t.baseUrl,
    "jira",
    { code, state: started.state },
    started.cookie,
  );
  expect(back.status).toBe(302);
  return (await t.db.withTenant(tenant.id, (tx) =>
    integrationsRepo.findIntegrationByProvider(tx, "jira"),
  ))!;
}

const row = (tenant: SeededTenant) =>
  t.db.withTenant(
    tenant.id,
    async (tx) => (await integrationsRepo.findIntegrationByProvider(tx, "jira"))!,
  );

/**
 * Webhooks vivos no Jira fake registrados durante o teste. A URL é uma só para o app (ADR-0012) e o site
 * fake é o mesmo para todos os tenants, então o que separa os de um teste é terem nascido nele (cada teste
 * usa um tenant).
 */
let known = new Set<string>();
beforeEach(() => {
  known = new Set(t.integrations.state.webhooks.map((w) => w.id));
});
const webhooksOf = (_integrationId: string) =>
  t.integrations.state.webhooks.filter((w) => !known.has(w.id));

describe("Webhook do Jira só para projetos mapeados", () => {
  it("ao conectar, registra com project IN (PAG, CRM) na ordem de criação", async () => {
    const tenant = await newTenant();
    await addProject(tenant, "Pagamentos", "PAG", new Date("2026-01-01T00:00:00Z"));
    await addProject(tenant, "CRM", "CRM", new Date("2026-01-02T00:00:00Z"));
    await addProject(tenant, "Sem Jira", null, new Date("2026-01-03T00:00:00Z"));

    const integration = await connectJira(tenant);
    const hooks = webhooksOf(integration.id);
    expect(hooks).toHaveLength(1);
    expect(hooks[0]!.filter).toBe("project IN (PAG, CRM)");
    expect(hooks[0]!.url).toBe(sync.webhookUrl());
    expect(hooks[0]!.url).toMatch(/\/webhooks\/jira$/);
    expect(integration).toMatchObject({
      webhookJql: "project IN (PAG, CRM)",
      webhookExternalIds: [hooks[0]!.id],
      webhookExpiresAt: hooks[0]!.expiresAt,
    });
  });

  it("sem projeto mapeado, nenhum registro", async () => {
    const tenant = await newTenant();
    const integration = await connectJira(tenant);
    expect(webhooksOf(integration.id)).toEqual([]);
    expect(integration).toMatchObject({
      webhookJql: null,
      webhookExternalIds: [],
      webhookExpiresAt: null,
    });
  });

  it("filtro igual não refaz; conjunto novo apaga e registra de novo", async () => {
    const tenant = await newTenant();
    await addProject(tenant, "Pagamentos", "PAG", new Date("2026-01-01T00:00:00Z"));
    const integration = await connectJira(tenant);
    const [first] = webhooksOf(integration.id);

    expect(await sync.sync(tenant.id)).toEqual({ action: "none", filter: "project IN (PAG)" });
    expect(webhooksOf(integration.id)).toEqual([first]);

    await addProject(tenant, "CRM", "CRM", new Date("2026-01-02T00:00:00Z"));
    expect(await sync.sync(tenant.id)).toEqual({
      action: "registered",
      filter: "project IN (PAG, CRM)",
    });
    const hooks = webhooksOf(integration.id);
    expect(hooks).toHaveLength(1);
    expect(hooks[0]!.id).not.toBe(first!.id);
    expect((await row(tenant)).webhookExternalIds).toEqual([hooks[0]!.id]);
  });

  it("sincronizações simultâneas não registram dois webhooks", async () => {
    const tenant = await newTenant();
    const integration = await connectJira(tenant);
    await addProject(tenant, "Pagamentos", "PAG", new Date("2026-01-01T00:00:00Z"));
    const results = await Promise.all([
      sync.sync(tenant.id),
      sync.sync(tenant.id),
      sync.sync(tenant.id),
    ]);
    expect(results.map((r) => r.action).sort()).toEqual(["none", "none", "registered"]);
    expect(webhooksOf(integration.id)).toHaveLength(1);
  });

  it("reconectar apaga no Jira o webhook da conexão anterior", async () => {
    const tenant = await newTenant();
    await addProject(tenant, "Pagamentos", "PAG", new Date("2026-01-01T00:00:00Z"));
    const first = await connectJira(tenant);
    const [oldHook] = webhooksOf(first.id);
    const second = await connectJira(tenant);
    expect(second.id).toBe(first.id);
    const hooks = webhooksOf(second.id);
    expect(hooks).toHaveLength(1);
    expect(hooks[0]!.id).not.toBe(oldHook!.id);
  });

  /** Faz `registerWebhook` do Jira fake rodar `during` antes de responder (simula uma corrida). */
  function interceptRegister(during: () => Promise<void>) {
    const create = t.integrations.issueTracker.create;
    return vi.spyOn(t.integrations.issueTracker, "create").mockImplementation((connection) => {
      const tracker: IssueTrackerProvider = create(connection);
      const register = tracker.registerWebhook.bind(tracker);
      tracker.registerWebhook = async (input) => {
        const created = await register(input);
        await during();
        return created;
      };
      return tracker;
    });
  }

  it("desconectada enquanto o Jira registrava: não grava e apaga o webhook novo", async () => {
    const tenant = await newTenant();
    const integration = await connectJira(tenant);
    await addProject(tenant, "Pagamentos", "PAG", new Date("2026-01-01T00:00:00Z"));
    // Credenciais removidas por fora da trava (ex. outra rotina): a gravação final precisa conferir.
    const spy = interceptRegister(() =>
      t.db
        .withTenant(tenant.id, (tx) =>
          integrationsRepo.updateIntegration(tx, integration.id, { status: "disconnected" }),
        )
        .then(() => undefined),
    );
    try {
      expect(await sync.sync(tenant.id)).toEqual({ action: "skipped", filter: null });
    } finally {
      spy.mockRestore();
    }
    expect(await row(tenant)).toMatchObject({
      status: "disconnected",
      webhookExternalIds: [],
      webhookJql: null,
    });
    expect(webhooksOf(integration.id)).toHaveLength(0);
  });

  it("desconectar espera a sincronização em andamento e não deixa webhook para trás", async () => {
    const tenant = await newTenant();
    const integration = await connectJira(tenant);
    await addProject(tenant, "Pagamentos", "PAG", new Date("2026-01-01T00:00:00Z"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let registering!: () => void;
    const started = new Promise<void>((resolve) => (registering = resolve));
    const spy = interceptRegister(async () => {
      registering();
      await gate;
    });
    try {
      const syncing = sync.sync(tenant.id);
      await started;
      const disconnecting = call(t.baseUrl, "DELETE", `/integrations/${integration.id}`, {
        token: tenant.users.admin!.token,
      });
      // O DELETE fica esperando a trava enquanto o registro não termina.
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();
      expect((await syncing).action).toBe("registered");
      expect((await disconnecting).status).toBe(204);
    } finally {
      spy.mockRestore();
    }
    expect(await row(tenant)).toMatchObject({ status: "disconnected", webhookExternalIds: [] });
    expect(webhooksOf(integration.id)).toHaveLength(0);
  });

  it("integração com escopo faltando não registra", async () => {
    const tenant = await newTenant();
    await addProject(tenant, "Pagamentos", "PAG", new Date("2026-01-01T00:00:00Z"));
    const integration = await connectJira(tenant, "fake-missing-scopes");
    expect(integration.status).toBe("error");
    expect(webhooksOf(integration.id)).toEqual([]);
    expect(await sync.sync(tenant.id)).toEqual({ action: "skipped", filter: null });
  });

  it("tenant sem Jira: nada a fazer", async () => {
    const tenant = await newTenant();
    expect(await sync.sync(tenant.id)).toEqual({ action: "skipped", filter: null });
  });
});
