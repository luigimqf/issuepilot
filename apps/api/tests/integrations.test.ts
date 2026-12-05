// T14: listar integrações, iniciar a conexão e callback do Jira (RF-005).
import { integrationListSchema, integrationSchema } from "@issue-pilot/contracts";
import { identityRepo, integrationsRepo } from "@issue-pilot/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

async function start(tenant: SeededTenant, provider = "jira") {
  const res = await call<{ authorizeUrl: string }>(
    t.baseUrl,
    "POST",
    `/integrations/${provider}/oauth/start`,
    {
      token: tenant.users.admin!.token,
    },
  );
  expect(res.status).toBe(200);
  return new URL(res.body.authorizeUrl);
}

/** Volta ao callback da API de teste com os parâmetros dados (o fake aponta para o API_URL do ambiente). */
async function callback(provider: string, params: Record<string, string>) {
  const response = await fetch(
    `${t.baseUrl}/integrations/${provider}/oauth/callback?${new URLSearchParams(params)}`,
    { redirect: "manual" },
  );
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  return {
    location,
    resultado: location.searchParams.get("resultado"),
    fornecedor: location.searchParams.get("fornecedor"),
  };
}

const listIntegrations = async (tenant: SeededTenant) => {
  const res = await call(t.baseUrl, "GET", "/integrations", { token: tenant.users.admin!.token });
  expect(res.status).toBe(200);
  return integrationListSchema.parse(res.body).data ?? [];
};

describe("Conectar Jira", () => {
  it("autoriza, volta com 'conectado' e grava a integração com o site e o evento", async () => {
    const tenant = await newTenant();
    const url = await start(tenant);
    expect(url.pathname).toBe("/api/integrations/jira/oauth/callback");
    const state = url.searchParams.get("state")!;

    const back = await callback("jira", { code: url.searchParams.get("code")!, state });
    expect(back.resultado).toBe("conectado");
    expect(back.fornecedor).toBe("jira");
    expect(back.location.pathname).toBe("/integracoes");

    const [jira] = await listIntegrations(tenant);
    expect(jira).toMatchObject({
      kind: "issue_tracker",
      provider: "jira",
      status: "connected",
      externalAccount: "https://acme.atlassian.net",
    });
    expect(jira!.missingScopes).toBeUndefined();
    expect(jira!.connectedBy).toEqual({
      id: tenant.users.admin!.id,
      name: expect.any(String),
    });
    expect(Date.now() - new Date(jira!.connectedAt!).getTime()).toBeLessThan(60_000);

    const events = await eventsOf(t.db, tenant.id, "integration.connected");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: "user",
      actorId: tenant.users.admin!.id,
      payload: { integrationId: jira!.id, provider: "jira", status: "connected" },
    });
  });

  it("credenciais nunca saem da API e ficam cifradas no banco", async () => {
    const tenant = await newTenant();
    const url = await start(tenant);
    await callback("jira", { code: "fake-ok", state: url.searchParams.get("state")! });

    const res = await call(t.baseUrl, "GET", "/integrations", { token: tenant.users.admin!.token });
    const raw = JSON.stringify(res.body);
    expect(raw).not.toMatch(/fake-access|fake-refresh|token|secret|credential|fake-cloud/i);
    for (const item of integrationListSchema.parse(res.body).data ?? []) {
      expect(Object.keys(integrationSchema.strict().parse(item))).not.toContain(
        "encryptedCredentials",
      );
    }

    const row = await t.db.withTenant(tenant.id, (tx) =>
      integrationsRepo.findIntegrationByProvider(tx, "jira"),
    );
    expect(row!.encryptedCredentials).toBeInstanceOf(Buffer);
    expect(row!.encryptedCredentials!.toString("latin1")).not.toContain("fake-access");
    expect(row!.externalAccountId).toBe("fake-cloud-acme");
  });

  it("reconectar reaproveita a linha do tipo", async () => {
    const tenant = await newTenant();
    for (let i = 0; i < 2; i++) {
      const url = await start(tenant);
      expect(
        (await callback("jira", { code: "fake-ok", state: url.searchParams.get("state")! }))
          .resultado,
      ).toBe("conectado");
    }
    expect(await listIntegrations(tenant)).toHaveLength(1);
    expect(await eventsOf(t.db, tenant.id, "integration.connected")).toHaveLength(2);
  });
});

describe("Conta do Jira com acesso a mais de um site", () => {
  const jiraRow = (tenant: SeededTenant) =>
    t.db.withTenant(tenant.id, (tx) => integrationsRepo.findIntegrationByProvider(tx, "jira"));

  it("vários sites e nenhum conectado no tenant → varios_sites, sem gravar", async () => {
    const tenant = await newTenant();
    const url = await start(tenant);
    const back = await callback("jira", {
      code: "fake-multiple-sites",
      state: url.searchParams.get("state")!,
    });
    expect(back.resultado).toBe("varios_sites");
    expect(back.fornecedor).toBe("jira");
    expect(await jiraRow(tenant)).toBeNull();
    expect(await eventsOf(t.db, tenant.id, "integration.connected")).toHaveLength(0);
  });

  it("reconexão com vários sites: vale o site já conectado", async () => {
    const tenant = await newTenant();
    let url = await start(tenant);
    await callback("jira", { code: "fake-ok", state: url.searchParams.get("state")! });
    url = await start(tenant);
    const back = await callback("jira", {
      code: "fake-multiple-sites",
      state: url.searchParams.get("state")!,
    });
    expect(back.resultado).toBe("conectado");
    expect(await jiraRow(tenant)).toMatchObject({
      externalAccountId: "fake-cloud-acme",
      externalAccount: "https://acme.atlassian.net",
    });
  });
});

describe("Quem iniciou perde o acesso durante o fluxo", () => {
  it("sem integrations.manage na volta → erro, sem gravar", async () => {
    const tenant = await newTenant();
    const url = await start(tenant);
    // Rebaixado nos 10 minutos do fluxo: o papel de Tenant Admin sai.
    await t.db.withTenant(tenant.id, async (tx) => {
      for (const id of tenant.users.admin!.assignmentIds)
        await identityRepo.deleteAssignment(tx, id);
    });
    const back = await callback("jira", { code: "fake-ok", state: url.searchParams.get("state")! });
    expect(back.resultado).toBe("erro");
    expect(
      await t.db.withTenant(tenant.id, (tx) =>
        integrationsRepo.findIntegrationByProvider(tx, "jira"),
      ),
    ).toBeNull();
  });

  it("tenant suspenso na volta → erro, sem gravar", async () => {
    const tenant = await newTenant();
    const url = await start(tenant, "github");
    await t.db.withPlatform((tx) => identityRepo.updateTenantStatus(tx, tenant.id, "suspended"));
    const back = await callback("github", Object.fromEntries(url.searchParams));
    expect(back.resultado).toBe("erro");
    expect(
      await t.db.withTenant(tenant.id, (tx) =>
        integrationsRepo.findIntegrationByProvider(tx, "github"),
      ),
    ).toBeNull();
  });
});

describe("Autorização cancelada no fornecedor", () => {
  it("error=access_denied → cancelado, sem gravar", async () => {
    const tenant = await newTenant();
    const url = await start(tenant);
    const back = await callback("jira", {
      error: "access_denied",
      state: url.searchParams.get("state")!,
    });
    expect(back.resultado).toBe("cancelado");
    expect(await listIntegrations(tenant)).toEqual([]);
  });
});

describe("Escopos insuficientes", () => {
  it("integração fica com erro listando os escopos que faltam", async () => {
    const tenant = await newTenant();
    const url = await start(tenant);
    const back = await callback("jira", {
      code: "fake-missing-scopes",
      state: url.searchParams.get("state")!,
    });
    expect(back.resultado).toBe("escopos");
    const [jira] = await listIntegrations(tenant);
    expect(jira).toMatchObject({ status: "error", missingScopes: ["manage:jira-webhook"] });
  });
});

describe("state inválido", () => {
  it("desconhecido, ausente ou reusado → erro, sem gravar", async () => {
    const tenant = await newTenant();
    expect((await callback("jira", { code: "fake-ok", state: "x".repeat(43) })).resultado).toBe(
      "erro",
    );
    expect((await callback("jira", { code: "fake-ok" })).resultado).toBe("erro");
    expect(await listIntegrations(tenant)).toEqual([]);

    const url = await start(tenant);
    const state = url.searchParams.get("state")!;
    expect((await callback("jira", { code: "fake-ok", state })).resultado).toBe("conectado");
    expect((await callback("jira", { code: "fake-ok", state })).resultado).toBe("erro");
  });

  it("state do GitHub não serve no callback do Jira", async () => {
    const tenant = await newTenant();
    const url = await start(tenant, "github");
    const back = await callback("jira", { code: "fake-ok", state: url.searchParams.get("state")! });
    expect(back.resultado).toBe("erro");
    expect(await listIntegrations(tenant)).toEqual([]);
  });

  it("fornecedor fora do ar → erro", async () => {
    const tenant = await newTenant();
    const url = await start(tenant);
    expect(
      (await callback("jira", { code: "fake-error", state: url.searchParams.get("state")! }))
        .resultado,
    ).toBe("erro");
    expect(await listIntegrations(tenant)).toEqual([]);
  });

  it("fornecedor desconhecido no callback → erro", async () => {
    const back = await callback("gitlab", { code: "x", state: "y" });
    expect(back.resultado).toBe("erro");
  });
});

describe("Apenas admin conecta", () => {
  it("PO recebe 403 FORBIDDEN em POST /integrations/jira/oauth/start", async () => {
    const tenant = await newTenant();
    const res = await call(t.baseUrl, "POST", "/integrations/jira/oauth/start", {
      token: tenant.users.po!.token,
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "FORBIDDEN" });
  });

  it("sem login, 401", async () => {
    expect((await call(t.baseUrl, "GET", "/integrations")).status).toBe(401);
  });

  it("tenant não vê a integração de outro", async () => {
    const [a, b] = await Promise.all([newTenant(), newTenant()]);
    const url = await start(a);
    await callback("jira", { code: "fake-ok", state: url.searchParams.get("state")! });
    expect(await listIntegrations(a)).toHaveLength(1);
    expect(await listIntegrations(b)).toEqual([]);
  });
});

describe("Instalar GitHub App", () => {
  it("posse conferida; conta e permissões gravadas; sem credencial guardada", async () => {
    const tenant = await newTenant();
    const url = await start(tenant, "github");
    expect(url.pathname).toBe("/api/integrations/github/oauth/callback");
    const params = Object.fromEntries(url.searchParams);
    expect(params.setup_action).toBe("install");

    const back = await callback("github", params);
    expect(back.resultado).toBe("conectado");
    expect(back.fornecedor).toBe("github");

    const [github] = await listIntegrations(tenant);
    expect(github).toMatchObject({
      kind: "git",
      provider: "github",
      status: "connected",
      externalAccount: "acme",
    });
    expect(github!.grantedScopes).toEqual(
      expect.arrayContaining(["contents:write", "pull_requests:write", "metadata:read"]),
    );
    const row = await t.db.withTenant(tenant.id, (tx) =>
      integrationsRepo.findIntegrationByProvider(tx, "github"),
    );
    expect(row).toMatchObject({
      externalAccountId: params.installation_id,
      encryptedCredentials: null,
    });
    const [event] = await eventsOf(t.db, tenant.id, "integration.connected");
    expect(event!.payload).toMatchObject({ provider: "github", externalAccount: "acme" });
  });

  it("instalação que não é do usuário → erro, sem gravar", async () => {
    const tenant = await newTenant();
    const params = Object.fromEntries((await start(tenant, "github")).searchParams);
    expect((await callback("github", { ...params, code: "fake-not-owner" })).resultado).toBe(
      "erro",
    );
    expect(await listIntegrations(tenant)).toEqual([]);
  });

  it("sem installation_id ou com valor não numérico → erro", async () => {
    const tenant = await newTenant();
    const params = Object.fromEntries((await start(tenant, "github")).searchParams);
    expect((await callback("github", { ...params, installation_id: "../1" })).resultado).toBe(
      "erro",
    );
    expect(await listIntegrations(tenant)).toEqual([]);
  });
});

describe("Instalação do GitHub já conectada a outro tenant", () => {
  it("recusa com instalacao_em_uso e não grava nada no meu tenant", async () => {
    const [other, mine] = await Promise.all([newTenant(), newTenant()]);
    const first = Object.fromEntries((await start(other, "github")).searchParams);
    expect((await callback("github", first)).resultado).toBe("conectado");

    const second = Object.fromEntries((await start(mine, "github")).searchParams);
    const back = await callback("github", { ...second, installation_id: first.installation_id! });
    expect(back.resultado).toBe("instalacao_em_uso");
    expect(await listIntegrations(mine)).toEqual([]);
    expect(await eventsOf(t.db, mine.id, "integration.connected")).toEqual([]);
  });

  it("o mesmo tenant reinstalando a mesma instalação continua conectado", async () => {
    const tenant = await newTenant();
    const first = Object.fromEntries((await start(tenant, "github")).searchParams);
    await callback("github", first);
    const again = Object.fromEntries((await start(tenant, "github")).searchParams);
    const back = await callback("github", {
      ...again,
      installation_id: first.installation_id!,
      setup_action: "update",
    });
    expect(back.resultado).toBe("conectado");
    expect(await listIntegrations(tenant)).toHaveLength(1);
  });
});

describe("Pedido de instalação do GitHub aguardando o dono da organização", () => {
  it("setup_action=request → pedido_enviado e nada conectado", async () => {
    const tenant = await newTenant();
    const { state } = Object.fromEntries((await start(tenant, "github")).searchParams);
    const back = await callback("github", {
      code: "fake-ok",
      setup_action: "request",
      state: state!,
    });
    expect(back.resultado).toBe("pedido_enviado");
    expect(await listIntegrations(tenant)).toEqual([]);
  });
});
