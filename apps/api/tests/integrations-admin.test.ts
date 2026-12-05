// T18 e T19: testar conexão (com renovação do token sob trava) e desconectar.
import { integrationSchema } from "@issue-pilot/contracts";
import { integrationsRepo, projectsRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { IntegrationError } from "@issue-pilot/integrations";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { IntegrationCredentialsService } from "../src/modules/integrations/integration-credentials.service.js";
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

const newTenant = () =>
  seedTenant(t.db, {
    name: "Acme",
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      po: { roles: [{ roleKey: "po" }] },
    },
  });

async function connect(tenant: SeededTenant, provider: "jira" | "github", code = "fake-ok") {
  const res = await call<{ authorizeUrl: string }>(
    t.baseUrl,
    "POST",
    `/integrations/${provider}/oauth/start`,
    {
      token: tenant.users.admin!.token,
    },
  );
  const params = Object.fromEntries(new URL(res.body.authorizeUrl).searchParams);
  const back = await fetch(
    `${t.baseUrl}/integrations/${provider}/oauth/callback?${new URLSearchParams({ ...params, code })}`,
    { redirect: "manual" },
  );
  expect(back.status).toBe(302);
  return (await t.db.withTenant(tenant.id, (tx) =>
    integrationsRepo.findIntegrationByProvider(tx, provider),
  ))!;
}

const testConnection = (tenant: SeededTenant, id: string, token = tenant.users.admin!.token) =>
  call(t.baseUrl, "POST", `/integrations/${id}/test`, { token });

describe("Testar conexão", () => {
  it("Jira saudável: connected, lastTestedAt preenchido, sem evento de mudança", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "jira");
    const res = await testConnection(tenant, integration.id);
    expect(res.status).toBe(200);
    const body = integrationSchema.parse(res.body);
    expect(body).toMatchObject({ status: "connected", lastTestError: null });
    expect(body.lastTestedAt).toEqual(expect.any(String));
    expect(await eventsOf(t.db, tenant.id, "integration.status_changed")).toEqual([]);
  });

  it("token revogado: error com a mensagem da spec e integration.status_changed", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "jira", "fake-revoked");
    const res = await testConnection(tenant, integration.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "error",
      lastTestError: "Não foi possível acessar o Jira. Reconecte a integração.",
    });
    const [event] = await eventsOf(t.db, tenant.id, "integration.status_changed");
    expect(event).toMatchObject({
      actorId: tenant.users.admin!.id,
      payload: { integrationId: integration.id, from: "connected", to: "error", reason: "revoked" },
    });
  });

  it("fornecedor fora do ar: 424 INTEGRATION_UNAVAILABLE, sem mudar o status", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "jira", "fake-unavailable");
    const res = await testConnection(tenant, integration.id);
    expect(res.status).toBe(424);
    expect(res.body).toMatchObject({ code: "INTEGRATION_UNAVAILABLE" });
    const row = await t.db.withTenant(tenant.id, (tx) =>
      integrationsRepo.findIntegration(tx, integration.id),
    );
    expect(row).toMatchObject({ status: "connected", lastTestedAt: null });
  });

  it("escopo faltando continua error mesmo com o teste passando", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "jira", "fake-missing-scopes");
    const res = await testConnection(tenant, integration.id);
    expect(res.body).toMatchObject({
      status: "error",
      lastTestError: null,
      missingScopes: ["manage:jira-webhook"],
    });
  });

  it("GitHub: instalação removida no GitHub → error com a mensagem do GitHub", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "github");
    expect((await testConnection(tenant, integration.id)).body).toMatchObject({
      status: "connected",
    });
    t.integrations.state.installations.get(integration.externalAccountId)!.uninstalled = true;
    expect((await testConnection(tenant, integration.id)).body).toMatchObject({
      status: "error",
      lastTestError: "Não foi possível acessar o GitHub. Reconecte a integração.",
    });
  });

  it("PO não testa (403); id de outro tenant ou inexistente → 404", async () => {
    const [a, b] = await Promise.all([newTenant(), newTenant()]);
    const integration = await connect(a, "jira");
    expect((await testConnection(a, integration.id, a.users.po!.token)).status).toBe(403);
    expect((await testConnection(b, integration.id)).status).toBe(404);
    expect((await testConnection(a, uuidv7())).status).toBe(404);
  });
});

describe("Renovação do token do Jira", () => {
  it("token vencido é renovado uma vez só, mesmo com chamadas simultâneas", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "jira");
    const credentials = t.app.get(IntegrationCredentialsService);
    const before = t.integrations.state.refreshes.length;
    const realNow = credentials.now;
    const fakeNow = t.integrations.state.now;
    // Duas horas depois: o token de 1 hora venceu (o fake emite o novo pelo mesmo relógio).
    const later = () => new Date(Date.now() + 2 * 60 * 60 * 1000);
    credentials.now = later;
    t.integrations.state.now = later;
    try {
      const tokens = await Promise.all([
        credentials.jiraAccessToken(tenant.id, integration.id),
        credentials.jiraAccessToken(tenant.id, integration.id),
        credentials.jiraAccessToken(tenant.id, integration.id),
      ]);
      expect(new Set(tokens)).toEqual(new Set(["fake-access:ok:2"]));
      expect(t.integrations.state.refreshes.length - before).toBe(1);
      // O novo par ficou gravado: a próxima chamada não renova de novo.
      expect(await credentials.jiraAccessToken(tenant.id, integration.id)).toBe("fake-access:ok:2");
    } finally {
      credentials.now = realNow;
      t.integrations.state.now = fakeNow;
    }
  });

  it("refresh recusado vira revoked", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "jira", "fake-revoked");
    const credentials = t.app.get(IntegrationCredentialsService);
    const realNow = credentials.now;
    credentials.now = () => new Date(Date.now() + 2 * 60 * 60 * 1000);
    try {
      await expect(credentials.jiraAccessToken(tenant.id, integration.id)).rejects.toMatchObject({
        code: "revoked",
      });
    } finally {
      credentials.now = realNow;
    }
  });
});

describe("Desconectar", () => {
  it("GitHub: desinstala o app, marca desconectada e grava integration.disconnected", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "github");
    const res = await call(t.baseUrl, "DELETE", `/integrations/${integration.id}`, {
      token: tenant.users.admin!.token,
    });
    expect(res.status).toBe(204);
    expect(t.integrations.state.installations.get(integration.externalAccountId)?.uninstalled).toBe(
      true,
    );
    const list = await call<{ data: Array<{ status: string }> }>(
      t.baseUrl,
      "GET",
      "/integrations",
      {
        token: tenant.users.admin!.token,
      },
    );
    expect(list.body.data).toEqual([
      expect.objectContaining({ provider: "github", status: "disconnected" }),
    ]);
    const [event] = await eventsOf(t.db, tenant.id, "integration.disconnected");
    expect(event!.payload).toMatchObject({
      integrationId: integration.id,
      provider: "github",
      externalAccount: "acme",
    });
  });

  it("GitHub fora do ar na desinstalação: 424 e nada muda (o app continuaria com acesso)", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "github");
    const uninstall = vi
      .spyOn(t.integrations.gitAuth, "uninstall")
      .mockRejectedValueOnce(new IntegrationError("unavailable", "GitHub fora do ar (teste)."));
    try {
      const res = await call(t.baseUrl, "DELETE", `/integrations/${integration.id}`, {
        token: tenant.users.admin!.token,
      });
      expect(res.status).toBe(424);
      expect(res.body).toMatchObject({
        code: "INTEGRATION_UNAVAILABLE",
        message: "O GitHub não respondeu. Tente de novo em alguns minutos.",
      });
    } finally {
      uninstall.mockRestore();
    }
    const row = await t.db.withTenant(tenant.id, (tx) =>
      integrationsRepo.findIntegration(tx, integration.id),
    );
    expect(row!.status).toBe("connected");
    expect(await eventsOf(t.db, tenant.id, "integration.disconnected")).toHaveLength(0);
  });

  it("GitHub já desinstalado direto no GitHub: desconecta mesmo assim", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "github");
    t.integrations.state.installations.get(integration.externalAccountId)!.uninstalled = true;
    const res = await call(t.baseUrl, "DELETE", `/integrations/${integration.id}`, {
      token: tenant.users.admin!.token,
    });
    expect(res.status).toBe(204);
  });

  it("Jira: apaga os webhooks e as credenciais", async () => {
    const tenant = await newTenant();
    await t.db.withTenant(tenant.id, (tx) =>
      projectsRepo.insertProject(tx, {
        id: uuidv7(),
        tenantId: tenant.id,
        name: "Pagamentos",
        issueTrackerProjectKey: "PAG",
      }),
    );
    const integration = await connect(tenant, "jira");
    const hookUrl = (id: string) =>
      t.integrations.state.webhooks.filter((w) => w.url.endsWith(`/webhooks/jira/${id}`));
    expect(hookUrl(integration.id)).toHaveLength(1);

    const res = await call(t.baseUrl, "DELETE", `/integrations/${integration.id}`, {
      token: tenant.users.admin!.token,
    });
    expect(res.status).toBe(204);
    expect(hookUrl(integration.id)).toEqual([]);
    const row = await t.db.withTenant(tenant.id, (tx) =>
      integrationsRepo.findIntegration(tx, integration.id),
    );
    expect(row).toMatchObject({
      status: "disconnected",
      encryptedCredentials: null,
      webhookExternalIds: [],
      webhookJql: null,
    });
    expect(await eventsOf(t.db, tenant.id, "integration.disconnected")).toHaveLength(1);
    // Desconectada: testar e desconectar de novo não acham a integração.
    expect((await testConnection(tenant, integration.id)).status).toBe(404);
    expect(
      (
        await call(t.baseUrl, "DELETE", `/integrations/${integration.id}`, {
          token: tenant.users.admin!.token,
        })
      ).status,
    ).toBe(404);
  });

  it("Jira com token revogado: as credenciais saem do mesmo jeito", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "jira", "fake-revoked");
    const res = await call(t.baseUrl, "DELETE", `/integrations/${integration.id}`, {
      token: tenant.users.admin!.token,
    });
    expect(res.status).toBe(204);
    const row = await t.db.withTenant(tenant.id, (tx) =>
      integrationsRepo.findIntegration(tx, integration.id),
    );
    expect(row).toMatchObject({ status: "disconnected", encryptedCredentials: null });
  });

  it("PO não desconecta", async () => {
    const tenant = await newTenant();
    const integration = await connect(tenant, "jira");
    const res = await call(t.baseUrl, "DELETE", `/integrations/${integration.id}`, {
      token: tenant.users.po!.token,
    });
    expect(res.status).toBe(403);
  });
});
