// T14: listar integrações, iniciar a conexão e callback do Jira (RF-005).
import { createHash } from "node:crypto";
import { Logger } from "@nestjs/common";
import {
  integrationListSchema,
  integrationSchema,
  statusMappingListSchema,
} from "@issue-pilot/contracts";
import { identityRepo, integrationsRepo, projectsRepo } from "@issue-pilot/db";
import { FAKE_JIRA_SECOND_SITE, IntegrationError } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  oauthCallback,
  seedTenant,
  startOAuth,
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

/** Cookie do state de cada fluxo iniciado: o que o navegador de quem iniciou manda no callback (T36). */
const bindingCookies = new Map<string, string>();

async function start(tenant: SeededTenant, provider: "jira" | "github" = "jira") {
  const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, provider);
  bindingCookies.set(started.state, started.cookie);
  return started.url;
}

/**
 * Volta ao callback da API de teste com os parâmetros dados (o fake aponta para o API_URL do ambiente).
 * Por padrão manda o cookie do state, como o navegador de quem iniciou; `null` volta sem cookie.
 */
async function callback(
  provider: string,
  params: Record<string, string>,
  cookie: string | null = bindingCookies.get(params.state ?? "") ?? null,
) {
  const response = await oauthCallback(t.baseUrl, provider, params, cookie ?? undefined);
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  return {
    location,
    resultado: location.searchParams.get("resultado"),
    fornecedor: location.searchParams.get("fornecedor"),
    setCookie: response.headers.get("set-cookie"),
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

describe("Escolha do site do Jira (segunda revisão, R6 e R7)", () => {
  const jiraRow = (tenant: SeededTenant) =>
    t.db.withTenant(tenant.id, (tx) => integrationsRepo.findIntegrationByProvider(tx, "jira"));

  async function connectThenDisconnect(tenant: SeededTenant) {
    const url = await start(tenant);
    await callback("jira", { code: "fake-ok", state: url.searchParams.get("state")! });
    const row = (await jiraRow(tenant))!;
    const res = await call(t.baseUrl, "DELETE", `/integrations/${row.id}`, {
      token: tenant.users.admin!.token,
    });
    expect(res.status).toBe(204);
  }

  it("integração desconectada no site acme não conta: vários sites → varios_sites, nada gravado", async () => {
    const tenant = await newTenant();
    await connectThenDisconnect(tenant);
    const before = await eventsOf(t.db, tenant.id, "integration.connected");
    const url = await start(tenant);
    const back = await callback("jira", {
      code: "fake-multiple-sites",
      state: url.searchParams.get("state")!,
    });
    expect(back.resultado).toBe("varios_sites");
    expect(await jiraRow(tenant)).toMatchObject({ status: "disconnected" });
    expect(await eventsOf(t.db, tenant.id, "integration.connected")).toHaveLength(before.length);
  });

  it("integração com erro no site acme conta como conectada: vários sites → acme", async () => {
    const tenant = await newTenant();
    let url = await start(tenant);
    await callback("jira", { code: "fake-missing-scopes", state: url.searchParams.get("state")! });
    expect(await jiraRow(tenant)).toMatchObject({ status: "error" });
    url = await start(tenant);
    const back = await callback("jira", {
      code: "fake-multiple-sites",
      state: url.searchParams.get("state")!,
    });
    expect(back.resultado).toBe("conectado");
    expect(await jiraRow(tenant)).toMatchObject({ externalAccountId: "fake-cloud-acme" });
  });

  it("conta sem nenhum site autorizado → erro (não varios_sites), nada gravado", async () => {
    const tenant = await newTenant();
    const auth = t.integrations.issueTrackerAuth;
    const original = auth.exchangeCode.bind(auth);
    const exchange = vi
      .spyOn(auth, "exchangeCode")
      .mockImplementationOnce(async (code) => ({ ...(await original(code)), sites: [] }));
    try {
      const url = await start(tenant);
      const back = await callback("jira", {
        code: "fake-ok",
        state: url.searchParams.get("state")!,
      });
      expect(back.resultado).toBe("erro");
      expect(await jiraRow(tenant)).toBeNull();
    } finally {
      exchange.mockRestore();
    }
  });
});

describe("Troca de site do Jira (terceira revisão, achado A)", () => {
  const jiraRow = (tenant: SeededTenant) =>
    t.db.withTenant(tenant.id, (tx) => integrationsRepo.findIntegrationByProvider(tx, "jira"));
  const connectWith = async (tenant: SeededTenant, code: string) => {
    const url = await start(tenant);
    return callback("jira", { code, state: url.searchParams.get("state")! });
  };
  const disconnect = async (tenant: SeededTenant) => {
    const row = (await jiraRow(tenant))!;
    const res = await call(t.baseUrl, "DELETE", `/integrations/${row.id}`, {
      token: tenant.users.admin!.token,
    });
    expect(res.status).toBe(204);
  };
  const addProject = async (tenant: SeededTenant, name: string, key: string | null = null) => {
    const id = uuidv7();
    await t.db.withTenant(tenant.id, (tx) =>
      projectsRepo.insertProject(tx, {
        id,
        tenantId: tenant.id,
        name,
        issueTrackerProjectKey: key,
      }),
    );
    return id;
  };
  const putMappings = async (tenant: SeededTenant, body: unknown) => {
    const res = await call(t.baseUrl, "PUT", "/status-mappings", {
      token: tenant.users.admin!.token,
      body,
    });
    expect(res.status).toBe(200);
  };
  const getMappings = async (tenant: SeededTenant, projectId?: string) => {
    const res = await call(
      t.baseUrl,
      "GET",
      `/status-mappings${projectId ? `?projectId=${projectId}` : ""}`,
      { token: tenant.users.admin!.token },
    );
    expect(res.status).toBe(200);
    return statusMappingListSchema.parse(res.body).data ?? [];
  };
  const states = [
    "needs_info",
    "ready",
    "spec_generating",
    "spec_review",
    "spec_approved",
    "implementing",
    "quality_check",
    "impl_review",
    "pr_draft",
    "in_code_review",
    "done",
    "escalated",
  ] as const;
  /** Padrão do tenant: needs_info com status e labels, spec_review só com status, o resto com ip:<estado>. */
  const tenantMapping = () =>
    states.map((state) =>
      state === "needs_info"
        ? { state, externalStatus: "10000", labels: ["po"] }
        : state === "spec_review"
          ? { state, externalStatus: "10001", labels: [] }
          : { state, externalStatus: null, labels: [`ip:${state}`] },
    );
  // A URL é uma só para o app (ADR-0012): os webhooks da integração são os dos ids gravados nela.
  const webhooksOf = (ids: readonly string[]) =>
    t.integrations.state.webhooks.filter((w) => ids.includes(w.id));

  for (const [label, code] of [
    ["conectado", "fake-ok"],
    ["com erro", "fake-missing-scopes"],
  ] as const) {
    it(`Jira ${label} no acme + conta só com beta → outro_site, linha e webhooks intocados`, async () => {
      const tenant = await newTenant();
      await addProject(tenant, "Pagamentos", "PAG");
      await connectWith(tenant, code);
      const before = (await jiraRow(tenant))!;
      // Com escopos faltando (sem manage:jira-webhook), o webhook não é registrado.
      expect(before.webhookExternalIds).toHaveLength(code === "fake-ok" ? 1 : 0);
      const hooksBefore = webhooksOf(before.webhookExternalIds).map((w) => ({ ...w }));
      const connectedBefore = await eventsOf(t.db, tenant.id, "integration.connected");

      const back = await connectWith(tenant, "fake-other-site");

      expect(back.resultado).toBe("outro_site");
      expect(back.fornecedor).toBe("jira");
      expect(await jiraRow(tenant)).toEqual(before);
      // O console tira o {site} do texto da integração Jira que o GET /integrations devolve (T54).
      expect(await listIntegrations(tenant)).toEqual([
        expect.objectContaining({
          provider: "jira",
          externalAccount: "https://acme.atlassian.net",
        }),
      ]);
      expect(webhooksOf(before.webhookExternalIds)).toEqual(hooksBefore);
      expect(await eventsOf(t.db, tenant.id, "integration.connected")).toHaveLength(
        connectedBefore.length,
      );
    });
  }

  it("desconectado no acme + conta só com beta → site_trocado, status limpos e labels mantidas", async () => {
    const tenant = await newTenant();
    const withStatus = await addProject(tenant, "Pagamentos");
    const onlyLabels = await addProject(tenant, "CRM");
    await connectWith(tenant, "fake-ok");
    await putMappings(tenant, { mappings: tenantMapping() });
    await putMappings(tenant, {
      projectId: withStatus,
      mappings: [
        { state: "spec_review", externalStatus: "10002", labels: [] },
        { state: "ready", externalStatus: "10001", labels: ["pronta"] },
      ],
    });
    await putMappings(tenant, {
      projectId: onlyLabels,
      mappings: [{ state: "done", externalStatus: null, labels: ["feito"] }],
    });
    await disconnect(tenant);
    const updatedBefore = await eventsOf(t.db, tenant.id, "status_mapping.updated");

    const back = await connectWith(tenant, "fake-other-site");

    expect(back.resultado).toBe("site_trocado");
    expect(back.fornecedor).toBe("jira");
    expect(await jiraRow(tenant)).toMatchObject({
      status: "connected",
      externalAccountId: FAKE_JIRA_SECOND_SITE.id,
      externalAccount: FAKE_JIRA_SECOND_SITE.url,
    });
    expect(await listIntegrations(tenant)).toEqual([
      expect.objectContaining({
        provider: "jira",
        status: "connected",
        externalAccount: "https://beta.atlassian.net",
      }),
    ]);

    const tenantDefaults = await getMappings(tenant);
    expect(tenantDefaults).toHaveLength(12);
    expect(tenantDefaults.every((m) => m.externalStatus == null)).toBe(true);
    expect(tenantDefaults.find((m) => m.state === "needs_info")?.labels).toEqual(["po"]);
    expect(tenantDefaults.find((m) => m.state === "spec_review")?.labels).toEqual([
      "ip:spec_review",
    ]);
    expect(tenantDefaults.find((m) => m.state === "done")?.labels).toEqual(["ip:done"]);

    const project = await getMappings(tenant, withStatus);
    // spec_review só tinha status: a sobreposição sai e o estado herda do padrão.
    expect(project.find((m) => m.state === "spec_review")).toMatchObject({
      source: "tenant",
      labels: ["ip:spec_review"],
    });
    expect(project.find((m) => m.state === "ready")).toMatchObject({
      source: "project",
      labels: ["pronta"],
    });
    expect(project.find((m) => m.state === "ready")?.externalStatus).toBeFalsy();
    expect((await getMappings(tenant, onlyLabels)).find((m) => m.state === "done")).toMatchObject({
      source: "project",
      labels: ["feito"],
    });

    const updated = (await eventsOf(t.db, tenant.id, "status_mapping.updated")).slice(
      updatedBefore.length,
    );
    expect(updated.map((e) => e.projectId).sort()).toEqual([null, withStatus].sort());
    for (const event of updated) {
      expect(event).toMatchObject({
        actorType: "user",
        actorId: tenant.users.admin!.id,
        payload: { reason: "site_changed", scope: event.projectId ? "project" : "tenant" },
      });
    }
  });

  it("desconectado no acme + reconectar no acme → conectado, mapeamento intocado", async () => {
    const tenant = await newTenant();
    await connectWith(tenant, "fake-ok");
    await putMappings(tenant, { mappings: tenantMapping() });
    const mappingBefore = await getMappings(tenant);
    await disconnect(tenant);
    const updatedBefore = await eventsOf(t.db, tenant.id, "status_mapping.updated");

    const back = await connectWith(tenant, "fake-ok");

    expect(back.resultado).toBe("conectado");
    expect(await getMappings(tenant)).toEqual(mappingBefore);
    expect(await eventsOf(t.db, tenant.id, "status_mapping.updated")).toHaveLength(
      updatedBefore.length,
    );
  });

  it("desconectado no acme + beta com escopos faltando → escopos, com a limpeza feita", async () => {
    const tenant = await newTenant();
    await connectWith(tenant, "fake-ok");
    await putMappings(tenant, { mappings: tenantMapping() });
    await disconnect(tenant);
    const auth = t.integrations.issueTrackerAuth;
    const original = auth.exchangeCode.bind(auth);
    const exchange = vi.spyOn(auth, "exchangeCode").mockImplementationOnce(async () => ({
      ...(await original("fake-missing-scopes")),
      sites: [{ ...FAKE_JIRA_SECOND_SITE }],
    }));
    try {
      const back = await connectWith(tenant, "fake-ok");
      expect(back.resultado).toBe("escopos");
    } finally {
      exchange.mockRestore();
    }
    expect(await jiraRow(tenant)).toMatchObject({
      status: "error",
      externalAccountId: FAKE_JIRA_SECOND_SITE.id,
    });
    const tenantDefaults = await getMappings(tenant);
    expect(tenantDefaults.every((m) => m.externalStatus == null)).toBe(true);
    expect(tenantDefaults.find((m) => m.state === "spec_review")?.labels).toEqual([
      "ip:spec_review",
    ]);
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

  it("fornecedor desconhecido no callback → erro sem fornecedor (não vira Jira)", async () => {
    for (const provider of ["gitlab", "GitHub"]) {
      const back = await callback(provider, { code: "x", state: "y" });
      expect(back.resultado).toBe("erro");
      expect(back.fornecedor).toBeNull();
      expect(back.location.pathname).toBe("/integracoes");
    }
  });
});

describe("Recusa do state é logada com o motivo (teste manual da segunda revisão)", () => {
  async function warningsDuring(run: () => Promise<unknown>): Promise<string[]> {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    try {
      await run();
      return warn.mock.calls.map(([message]) => String(message));
    } finally {
      warn.mockRestore();
    }
  }

  it("state do GitHub no callback do Jira: loga o fornecedor do state, sem o state nem o code", async () => {
    const tenant = await newTenant();
    const params = Object.fromEntries((await start(tenant, "github")).searchParams);
    const logs = await warningsDuring(async () => {
      const back = await callback("jira", params);
      expect(back).toMatchObject({ resultado: "erro", fornecedor: "jira" });
    });
    expect(logs).toContainEqual(
      "State recusado no callback de jira: de outro fornecedor (github).",
    );
    for (const line of logs) {
      expect(line).not.toContain(params.state);
      expect(line).not.toContain(params.code);
    }
  });

  it("desconhecido, malformado, sem state e fornecedor inválido também são logados", async () => {
    const logs = await warningsDuring(async () => {
      await callback("jira", { code: "fake-ok", state: "x".repeat(43) });
      await callback("jira", { code: "fake-ok", state: "curto" });
      await callback("jira", { code: "fake-ok" });
      await callback("GitHub", { code: "fake-ok", state: "y" });
    });
    expect(logs).toEqual(
      expect.arrayContaining([
        "State recusado no callback de jira: desconhecido, expirado ou já usado.",
        "State recusado no callback de jira: malformado.",
        "Callback de jira sem state ou com parâmetros inválidos.",
        'Callback com fornecedor desconhecido no caminho: "GitHub".',
      ]),
    );
  });
});

describe("state ligado ao navegador de quem iniciou (segunda revisão, R1)", () => {
  const sha256 = (value: string) => createHash("sha256").update(value).digest("base64url");
  const cleared = (provider: string) =>
    new RegExp(
      `^ip_oauth_binding=; Path=/api/integrations/${provider}/oauth/callback;.*Max-Age=0`,
      "i",
    );

  it("o start devolve o stateBinding (SHA-256 do state em base64url)", async () => {
    const tenant = await newTenant();
    const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, "jira");
    expect(started.stateBinding).toBe(sha256(started.state));
  });

  it("sem cookie → erro, nada gravado e o state fica consumido; o redirect apaga o cookie", async () => {
    const tenant = await newTenant();
    const url = await start(tenant);
    const state = url.searchParams.get("state")!;
    const back = await callback("jira", { code: "fake-ok", state }, null);
    expect(back.resultado).toBe("erro");
    expect(back.setCookie).toMatch(cleared("jira"));
    expect(await listIntegrations(tenant)).toEqual([]);
    // Quem iniciou não consegue mais usar o mesmo state.
    expect((await callback("jira", { code: "fake-ok", state })).resultado).toBe("erro");
    expect(await listIntegrations(tenant)).toEqual([]);
  });

  it("cookie de outro state → erro e nada gravado", async () => {
    const tenant = await newTenant();
    const mine = await start(tenant);
    const other = await startOAuth(t.baseUrl, tenant.users.admin!.token, "jira");
    const back = await callback(
      "jira",
      { code: "fake-ok", state: mine.searchParams.get("state")! },
      other.cookie,
    );
    expect(back.resultado).toBe("erro");
    expect(await listIntegrations(tenant)).toEqual([]);
  });

  it("cookie malformado ou com o próprio state no lugar do hash → erro", async () => {
    const tenant = await newTenant();
    for (const value of ["x", "", "%E0%A4%A"]) {
      const url = await start(tenant);
      const state = url.searchParams.get("state")!;
      const back = await callback("jira", { code: "fake-ok", state }, `ip_oauth_binding=${value}`);
      expect(back.resultado).toBe("erro");
    }
    const url = await start(tenant);
    const state = url.searchParams.get("state")!;
    expect(
      (await callback("jira", { code: "fake-ok", state }, `ip_oauth_binding=${state}`)).resultado,
    ).toBe("erro");
    expect(await listIntegrations(tenant)).toEqual([]);
  });

  it("cookie certo entre outros cookies → conecta e o redirect apaga o cookie", async () => {
    const tenant = await newTenant();
    const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, "jira");
    const back = await callback(
      "jira",
      { code: "fake-ok", state: started.state },
      `ip_fake_session=abc; ${started.cookie}; outro=1`,
    );
    expect(back.resultado).toBe("conectado");
    expect(back.setCookie).toMatch(cleared("jira"));
  });

  it("GitHub sem cookie → erro e a instalação não é gravada", async () => {
    const tenant = await newTenant();
    const params = Object.fromEntries((await start(tenant, "github")).searchParams);
    const back = await callback("github", params, null);
    expect(back.resultado).toBe("erro");
    expect(back.setCookie).toMatch(cleared("github"));
    expect(await listIntegrations(tenant)).toEqual([]);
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

describe("Trocar a instalação do GitHub (segunda revisão, R2)", () => {
  const installation = (id: string) => t.integrations.state.installations.get(id);
  const githubRow = (tenant: SeededTenant) =>
    t.db.withTenant(tenant.id, (tx) => integrationsRepo.findIntegrationByProvider(tx, "github"));

  it("conectar X e depois Y: a integração passa para Y e X é desinstalada", async () => {
    const tenant = await newTenant();
    const x = Object.fromEntries((await start(tenant, "github")).searchParams);
    expect((await callback("github", x)).resultado).toBe("conectado");
    const y = Object.fromEntries((await start(tenant, "github")).searchParams);
    expect((await callback("github", y)).resultado).toBe("conectado");

    expect(installation(x.installation_id!)?.uninstalled).toBe(true);
    expect(installation(y.installation_id!)?.uninstalled).toBe(false);
    expect(await githubRow(tenant)).toMatchObject({
      status: "connected",
      externalAccountId: y.installation_id,
    });
    expect(await listIntegrations(tenant)).toHaveLength(1);
  });

  it("Y já conectada a outro tenant → instalacao_em_uso e X intocada", async () => {
    const [mine, other] = await Promise.all([newTenant(), newTenant()]);
    const x = Object.fromEntries((await start(mine, "github")).searchParams);
    expect((await callback("github", x)).resultado).toBe("conectado");
    const y = Object.fromEntries((await start(other, "github")).searchParams);
    expect((await callback("github", y)).resultado).toBe("conectado");

    const again = Object.fromEntries((await start(mine, "github")).searchParams);
    const back = await callback("github", { ...again, installation_id: y.installation_id! });
    expect(back.resultado).toBe("instalacao_em_uso");
    expect(installation(x.installation_id!)?.uninstalled).toBe(false);
    expect(await githubRow(mine)).toMatchObject({ externalAccountId: x.installation_id });
  });

  it("reinstalar a mesma instalação não desinstala nada", async () => {
    const tenant = await newTenant();
    const x = Object.fromEntries((await start(tenant, "github")).searchParams);
    await callback("github", x);
    const again = Object.fromEntries((await start(tenant, "github")).searchParams);
    expect(
      (await callback("github", { ...again, installation_id: x.installation_id! })).resultado,
    ).toBe("conectado");
    expect(installation(x.installation_id!)?.uninstalled).toBe(false);
  });

  it("X já removida no GitHub ou GitHub fora ao desinstalar: Y fica conectada mesmo assim", async () => {
    const tenant = await newTenant();
    const x = Object.fromEntries((await start(tenant, "github")).searchParams);
    await callback("github", x);
    installation(x.installation_id!)!.uninstalled = true;
    const y = Object.fromEntries((await start(tenant, "github")).searchParams);
    expect((await callback("github", y)).resultado).toBe("conectado");

    const uninstall = vi
      .spyOn(t.integrations.gitAuth, "uninstall")
      .mockRejectedValueOnce(new IntegrationError("unavailable", "GitHub fora do ar (teste)."));
    try {
      const z = Object.fromEntries((await start(tenant, "github")).searchParams);
      expect((await callback("github", z)).resultado).toBe("conectado");
      expect(uninstall).toHaveBeenCalledWith(y.installation_id);
      expect(await githubRow(tenant)).toMatchObject({ externalAccountId: z.installation_id });
    } finally {
      uninstall.mockRestore();
    }
  });

  it("integração desconectada não é desinstalada de novo ao conectar outra", async () => {
    const tenant = await newTenant();
    const x = Object.fromEntries((await start(tenant, "github")).searchParams);
    await callback("github", x);
    const row = (await githubRow(tenant))!;
    expect(
      (
        await call(t.baseUrl, "DELETE", `/integrations/${row.id}`, {
          token: tenant.users.admin!.token,
        })
      ).status,
    ).toBe(204);
    const uninstall = vi.spyOn(t.integrations.gitAuth, "uninstall");
    try {
      const y = Object.fromEntries((await start(tenant, "github")).searchParams);
      expect((await callback("github", y)).resultado).toBe("conectado");
      expect(uninstall).not.toHaveBeenCalled();
    } finally {
      uninstall.mockRestore();
    }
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
