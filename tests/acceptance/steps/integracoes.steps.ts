// Steps de RF-005 (integrações) e RF-006 (mapeamento de status), feature 002.
// Rodam com os adapters fake (INTEGRATIONS_PROVIDER=fake): a URL de autorização do fake aponta direto para o
// callback da API, que redireciona de volta ao console. Os cenários do fornecedor (cancelado, escopos a menos,
// pedido de instalação, outra instalação) reescrevem a query desse callback no navegador.
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { integrationsRepo, projectsRepo } from "@issue-pilot/db";
import { apiUrl } from "../../e2e/urls.js";
import { Given, Then, When, type World } from "./fixtures.js";
import { clickInTemplates } from "./templates.steps.js";

type Provider = "jira" | "github";
const NAMES: Record<Provider, string> = { jira: "Jira", github: "GitHub" };

/** Troca parâmetros da volta do fornecedor (o callback da API) antes de o navegador chegar lá. */
export async function rewriteCallback(
  page: Page,
  provider: Provider,
  query: Record<string, string | null>,
): Promise<void> {
  await page.route(
    (url) =>
      url.href.startsWith(apiUrl) &&
      url.pathname.endsWith(`/integrations/${provider}/oauth/callback`),
    async (route) => {
      const url = new URL(route.request().url());
      for (const [key, value] of Object.entries(query)) {
        if (value === null) url.searchParams.delete(key);
        else url.searchParams.set(key, value);
      }
      await route.continue({ url: url.toString() });
    },
  );
}

/**
 * Clica em "Conectar <Fornecedor>" (ou no botão dado, como "Reconectar" no card com erro) e espera a volta à
 * tela de Integrações.
 */
async function connectInBrowser(
  page: Page,
  world: World,
  provider: Provider,
  button = `Conectar ${NAMES[provider]}`,
): Promise<void> {
  world.data.provider = provider;
  await page.goto("/integracoes");
  await card(page, provider).getByRole("button", { name: button, exact: true }).click();
  await page.waitForURL(/\/integracoes/);
  await expect(page.getByRole("heading", { level: 1, name: "Integrações" })).toBeVisible();
}

const card = (page: Page, provider: Provider) =>
  page.getByRole("region", { name: NAMES[provider], exact: true });

const integrationRow = (world: World, provider: Provider) =>
  world.db.withTenant(world.meTenant!.id, (tx) =>
    integrationsRepo.findIntegrationByProvider(tx, provider),
  );

async function connectViaApi(world: World, provider: Provider, query = {}) {
  world.data.provider = provider;
  const { resultado, params } = await world.connectIntegration(world.meTenant!, provider, query);
  expect(resultado).toBe("conectado");
  return params;
}

// ── Papéis ──
Given("que sou PO", async ({ world, page }) => {
  world.me = await world.addPerson(world.meTenant!, "po", "po");
  await world.signIn(page, world.me);
});

// ── Jira ──
When("clico em {string} e autorizo no Jira", async ({ world, page }, button: string) => {
  expect(["Conectar Jira", "Reconectar"]).toContain(button);
  await connectInBrowser(page, world, "jira", button);
});

Then("volto à tela de Integrações com {string}", async ({ page }, text: string) => {
  await expect(page).toHaveURL(/\/integracoes$/);
  await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
});

Then("a integração aparece como {string} com o site do Jira", async ({ page }, status: string) => {
  const jira = card(page, "jira");
  await expect(jira.getByText(status, { exact: true })).toBeVisible();
  await expect(jira.getByRole("link", { name: "acme.atlassian.net" })).toBeVisible();
});

Given("uma integração conectada", async ({ world }) => {
  await connectViaApi(world, "jira");
});

When(/^chamo GET \/integrations$/, async ({ world }) => {
  await world.call("GET", "/integrations", { token: world.meTenant!.people.admin!.token });
});

Then("a resposta não contém token nem segredo", async ({ world }) => {
  expect(world.last?.status).toBe(200);
  const raw = JSON.stringify(world.last?.body);
  expect(raw).not.toMatch(/fake-access|fake-refresh|token|secret|credential/i);
  expect(raw).toContain("acme.atlassian.net");
});

When("cancelo a autorização na tela do Jira", async ({ world, page }) => {
  await rewriteCallback(page, "jira", { code: null, error: "access_denied" });
  await connectInBrowser(page, world, "jira");
});

Given("que o Jira concedeu escopos a menos", async ({ page }) => {
  await rewriteCallback(page, "jira", { code: "fake-missing-scopes" });
});

Given(
  "que minha conta do Jira tem acesso a dois sites e nenhum está conectado no tenant",
  async ({ page }) => {
    await rewriteCallback(page, "jira", { code: "fake-multiple-sites" });
  },
);

// ── Troca de site do Jira (terceira revisão) ──
Given("o Jira com erro no site {string}", async ({ world }, site: string) => {
  // Escopos a menos: a integração nasce "Com erro" e o card mostra "Reconectar".
  world.data.provider = "jira";
  const { resultado } = await world.connectIntegration(world.meTenant!, "jira", {
    code: "fake-missing-scopes",
  });
  expect(resultado).toBe("escopos");
  const row = await integrationRow(world, "jira");
  expect(row).toMatchObject({ status: "error", externalAccount: `https://${site}` });
  world.data.jiraBefore = row;
});

Given("que minha conta do Jira só tem acesso ao site {string}", async ({ page }, site: string) => {
  expect(site).toBe("beta.atlassian.net"); // segundo site do adapter fake
  await rewriteCallback(page, "jira", { code: "fake-other-site" });
});

Then("a integração Jira continua no site {string}", async ({ world, page }, site: string) => {
  // Na tela (situação e site do card) e no banco (a linha não mudou: nada foi gravado).
  const jira = card(page, "jira");
  await expect(jira.getByText("Com erro", { exact: true })).toBeVisible();
  await expect(jira.getByRole("link", { name: site })).toBeVisible();
  const row = await integrationRow(world, "jira");
  expect(row).toMatchObject({ externalAccount: `https://${site}` });
  expect(row).toEqual(world.data.jiraBefore);
});

When("a conexão termina", async ({ world, page }) => {
  await connectInBrowser(page, world, "jira");
});

Then(
  "a integração fica {string} listando os escopos que faltam",
  async ({ page }, status: string) => {
    const jira = card(page, "jira");
    await expect(jira.getByText(status, { exact: true })).toBeVisible();
    await expect(jira).toContainText(
      "Faltam permissões: manage:jira-webhook. Reconecte e aceite todas as permissões.",
    );
  },
);

Given("uma integração com Jira cujo token foi revogado", async ({ world }) => {
  await connectViaApi(world, "jira", { code: "fake-revoked" });
});

When("clico em {string}", async ({ world, page }, button: string) => {
  // "Copiar modelo" (RF-008) é da tela de templates; os demais botões são dos cards de Integrações.
  if (button === "Copiar modelo") return clickInTemplates(world, page, button);
  if (!new URL(page.url()).pathname.startsWith("/integracoes")) await page.goto("/integracoes");
  const provider = (world.data.provider as Provider | undefined) ?? "jira";
  await card(page, provider).getByRole("button", { name: button }).click();
});

When(/^chamo POST \/integrations\/jira\/oauth\/start$/, async ({ world }) => {
  await world.call("POST", "/integrations/jira/oauth/start", { token: world.me!.token });
});

// ── GitHub ──
When(
  "clico em {string} e instalo o app na organização {string}",
  async ({ world, page }, button: string, org: string) => {
    expect(button).toBe("Conectar GitHub");
    expect(org).toBe("acme"); // conta da instalação no adapter fake
    await connectInBrowser(page, world, "github");
  },
);

Then("a integração GitHub aparece como {string}", async ({ page }, status: string) => {
  const github = card(page, "github");
  await expect(github.getByText(status, { exact: true })).toBeVisible();
  await expect(github.getByRole("link", { name: "acme" })).toBeVisible();
});

Given(
  "que a instalação do GitHub App na organização {string} já está conectada a outro tenant",
  async ({ world }, org: string) => {
    expect(org).toBe("acme");
    const other = await world.createTenant("Outra");
    const { resultado, params } = await world.connectIntegration(other, "github");
    expect(resultado).toBe("conectado");
    world.data.installationId = params.get("installation_id");
  },
);

When(
  "instalo o app na organização {string} pelo meu tenant",
  async ({ world, page }, org: string) => {
    expect(org).toBe("acme");
    await rewriteCallback(page, "github", {
      installation_id: world.data.installationId as string,
    });
    await connectInBrowser(page, world, "github");
  },
);

Then("nenhuma integração {word} é gravada no meu tenant", async ({ world }, name: string) => {
  const provider = (Object.keys(NAMES) as Provider[]).find((p) => NAMES[p] === name)!;
  expect(await integrationRow(world, provider)).toBeNull();
});

Given("que não sou dono da organização {string} no GitHub", async ({ page }, org: string) => {
  expect(org).toBe("acme");
  // O GitHub volta só com setup_action=request e o state quando um membro pede a instalação.
  await rewriteCallback(page, "github", {
    setup_action: "request",
    code: null,
    installation_id: null,
  });
});

When("clico em {string} e peço a instalação do app", async ({ world, page }, button: string) => {
  expect(button).toBe("Conectar GitHub");
  await connectInBrowser(page, world, "github");
});

Then("a integração GitHub continua não conectada", async ({ world, page }) => {
  expect(await integrationRow(world, "github")).toBeNull();
  await expect(card(page, "github").getByText("Desconectada", { exact: true })).toBeVisible();
});

Given("o GitHub conectado na organização {string}", async ({ world }, org: string) => {
  expect(org).toBe("acme");
  const params = await connectViaApi(world, "github");
  world.data.installationId = params.get("installation_id");
});

When("clico em {string} e confirmo", async ({ world, page }, button: string) => {
  const provider = (world.data.provider as Provider | undefined) ?? "github";
  await page.goto("/integracoes");
  await card(page, provider).getByRole("button", { name: button }).click();
  const dialog = page.getByRole("dialog", { name: `${button} ${NAMES[provider]}?` });
  await expect(dialog).toContainText(
    "A pipeline vai parar de sincronizar com o GitHub e o app do issue-pilot será desinstalado da organização acme. Deseja continuar?",
  );
  await dialog.getByRole("button", { name: button }).click();
  await expect(dialog).toBeHidden();
});

Then(
  "o app do issue-pilot é desinstalado da organização {string}",
  async ({ world, page }, org: string) => {
    await expect(card(page, "github").getByText("Desconectada", { exact: true })).toBeVisible();
    const row = await integrationRow(world, "github");
    expect(row).toMatchObject({ status: "disconnected", externalAccount: org });
    // O estado do GitHub (fake) vive no processo da API: a prova da desinstalação é que o GitHub não
    // conhece mais a instalação; conectar a mesma instalação de novo falha.
    const again = await world.connectIntegration(world.meTenant!, "github", {
      installation_id: world.data.installationId as string,
    });
    expect(again.resultado).toBe("erro");
  },
);

Then("a integração aparece como {string}", async ({ world, page }, status: string) => {
  const provider = (world.data.provider as Provider | undefined) ?? "github";
  await expect(card(page, provider).getByText(status, { exact: true })).toBeVisible();
});

// ── Webhook do Jira ──
Given("o Jira conectado", async ({ world }) => {
  await connectViaApi(world, "jira");
});

Given(
  "os projetos {string} e {string} mapeados no tenant",
  async ({ world }, first: string, second: string) => {
    const tenant = world.meTenant!;
    const base = Date.now();
    for (const [index, key] of [first, second].entries()) {
      const id = randomUUID();
      await world.db.withTenant(tenant.id, (tx) =>
        projectsRepo.insertProject(tx, {
          id,
          tenantId: tenant.id,
          name: key,
          issueTrackerProjectKey: key,
          createdAt: new Date(base + index * 1000),
        }),
      );
      tenant.projects[key] = id;
    }
  },
);

When("o webhook do Jira é registrado", async ({ world }) => {
  // Na 002 o registro acontece ao conectar; a feature 003 também o refaz quando o conjunto de projetos muda.
  await connectViaApi(world, "jira");
});

Then("o filtro do webhook é {string}", async ({ world }, filter: string) => {
  const row = await integrationRow(world, "jira");
  expect(row?.webhookJql).toBe(filter);
  expect(row?.webhookExternalIds).toHaveLength(1);
});

// ── Mapeamento de status ──
const STATUS_IDS: Record<string, string> = { "Em análise": "10001", "Revisão técnica": "10002" };

const mappingRow = (page: Page, state: string) =>
  page.getByRole("row", { name: new RegExp(`\\(${state}\\)`) });

async function clearLabels(page: Page, state: string) {
  const row = mappingRow(page, state);
  const remove = row.getByRole("button", { name: /^Remover label / });
  while ((await remove.count()) > 0) await remove.first().click();
}

When(
  "ligo {string} ao status {string} com a label {string} e salvo",
  async ({ world, page }, state: string, status: string, label: string) => {
    world.data.mapping = { state, status, label };
    await page.goto("/mapeamento-de-status");
    const row = mappingRow(page, state);
    await row.getByRole("combobox").selectOption({ label: status });
    await clearLabels(page, state);
    await row.getByRole("textbox").fill(label);
    await row.getByRole("textbox").press("Enter");
    await page.getByRole("button", { name: "Salvar" }).click();
  },
);

Then(/^GET \/status-mappings devolve esse mapeamento$/, async ({ world }) => {
  const { state, status, label } = world.data.mapping as {
    state: string;
    status: string;
    label: string;
  };
  const res = await world.call<{ data: Array<Record<string, unknown>> }>(
    "GET",
    "/status-mappings",
    {
      token: world.me!.token,
    },
  );
  expect(res.status).toBe(200);
  expect(res.body.data.find((m) => m.state === state)).toMatchObject({
    externalStatus: STATUS_IDS[status],
    externalStatusName: status,
    labels: [label],
    source: "tenant",
  });
});

When("tento salvar {string} sem status e sem label", async ({ page }, state: string) => {
  await page.goto("/mapeamento-de-status");
  await mappingRow(page, state).getByRole("combobox").selectOption("");
  await clearLabels(page, state);
  await page.getByRole("button", { name: "Salvar" }).click();
});

async function fullMapping(world: World, overrides: Record<string, string>) {
  const res = await world.call<{ data: Array<{ state: string; labels: string[] }> }>(
    "GET",
    "/status-mappings",
    { token: world.meTenant!.people.admin!.token },
  );
  return res.body.data.map((m) => ({
    state: m.state,
    externalStatus: overrides[m.state] ? STATUS_IDS[overrides[m.state]!] : null,
    labels: m.labels,
  }));
}

Given(
  "o padrão do tenant {string} → {string}",
  async ({ world }, state: string, status: string) => {
    await connectViaApi(world, "jira");
    const res = await world.call("PUT", "/status-mappings", {
      token: world.meTenant!.people.admin!.token,
      body: { mappings: await fullMapping(world, { [state]: status }) },
    });
    expect(res.status).toBe(200);
  },
);

Given(
  "o projeto {string} com {string} → {string}",
  async ({ world }, project: string, state: string, status: string) => {
    const tenant = world.meTenant!;
    const id = randomUUID();
    await world.db.withTenant(tenant.id, (tx) =>
      projectsRepo.insertProject(tx, { id, tenantId: tenant.id, name: project }),
    );
    tenant.projects[project] = id;
    const res = await world.call("PUT", "/status-mappings", {
      token: tenant.people.admin!.token,
      body: {
        projectId: id,
        mappings: [{ state, externalStatus: STATUS_IDS[status], labels: [] }],
      },
    });
    expect(res.status).toBe(200);
  },
);

Given(
  "o padrão do tenant {string} → {string}, sem labels",
  async ({ world }, state: string, status: string) => {
    await connectViaApi(world, "jira");
    const mappings = (await fullMapping(world, { [state]: status })).map((m) =>
      m.state === state ? { ...m, labels: [] } : m,
    );
    const res = await world.call("PUT", "/status-mappings", {
      token: world.meTenant!.people.admin!.token,
      body: { mappings },
    });
    expect(res.status).toBe(200);
  },
);

Given("o Jira desconectado do site {string}", async ({ world }, site: string) => {
  const row = await integrationRow(world, "jira");
  expect(row).toMatchObject({ externalAccount: `https://${site}` });
  const res = await world.call("DELETE", `/integrations/${row!.id}`, {
    token: world.meTenant!.people.admin!.token,
  });
  expect(res.status).toBe(204);
});

Then(
  "{string} fica sem status e com a label {string}",
  async ({ world, page }, state: string, label: string) => {
    // Na tela de Mapeamento de status e na API.
    await page.goto("/mapeamento-de-status");
    const row = mappingRow(page, state);
    await expect(row.getByRole("combobox")).toHaveValue("");
    await expect(row.getByRole("button", { name: /^Remover label / })).toHaveCount(1);
    await expect(row.getByRole("button", { name: `Remover label ${label}` })).toBeVisible();
    const res = await world.call<{ data: Array<Record<string, unknown>> }>(
      "GET",
      "/status-mappings",
      { token: world.meTenant!.people.admin!.token },
    );
    const mapping = res.body.data.find((m) => m.state === state);
    expect(mapping?.externalStatus ?? null).toBeNull();
    expect(mapping).toMatchObject({ labels: [label], source: "tenant" });
  },
);

Given("o Jira desconectado", async ({ world }) => {
  const token = world.meTenant!.people.admin!.token;
  const list = await world.call<{ data: Array<{ id: string; provider: string }> }>(
    "GET",
    "/integrations",
    { token },
  );
  const jira = list.body.data.find((i) => i.provider === "jira")!;
  const res = await world.call("DELETE", `/integrations/${jira.id}`, { token });
  expect(res.status).toBe(204);
});

When(
  "adiciono a label {string} em {string} e salvo",
  async ({ page }, label: string, state: string) => {
    await page.goto("/mapeamento-de-status");
    const row = mappingRow(page, state);
    await row.getByRole("textbox").fill(label);
    await row.getByRole("textbox").press("Enter");
    await page.getByRole("button", { name: "Salvar" }).click();
  },
);

Then(
  "{string} continua com o status {string}",
  async ({ world, page }, state: string, status: string) => {
    // Na tela (o select desabilitado mostra o nome gravado) e na API.
    await expect(mappingRow(page, state).getByRole("combobox")).toHaveValue(STATUS_IDS[status]!);
    const res = await world.call<{ data: Array<Record<string, unknown>> }>(
      "GET",
      "/status-mappings",
      { token: world.meTenant!.people.admin!.token },
    );
    expect(res.body.data.find((m) => m.state === state)).toMatchObject({
      externalStatus: STATUS_IDS[status],
      externalStatusName: status,
    });
  },
);

When("salvo o mapeamento padrão do tenant só com {string}", async ({ world }, state: string) => {
  world.data.before = (
    await world.call<{ data: unknown[] }>("GET", "/status-mappings", {
      token: world.meTenant!.people.admin!.token,
    })
  ).body.data;
  await world.call("PUT", "/status-mappings", {
    token: world.meTenant!.people.admin!.token,
    body: { mappings: [{ state, labels: [`ip:${state}`] }] },
  });
});

Then("o mapeamento padrão continua com os 12 estados", async ({ world }) => {
  const res = await world.call<{ data: Array<{ state: string }> }>("GET", "/status-mappings", {
    token: world.meTenant!.people.admin!.token,
  });
  expect(res.body.data).toHaveLength(12);
  expect(res.body.data).toEqual(world.data.before);
});

When("consulto o mapeamento efetivo de {string}", async ({ world }, project: string) => {
  await world.call("GET", `/status-mappings?projectId=${world.meTenant!.projects[project]}`, {
    token: world.meTenant!.people.admin!.token,
  });
});

Then("{string} aponta para {string}", async ({ world }, state: string, status: string) => {
  const body = world.last?.body as { data: Array<Record<string, unknown>> };
  expect(world.last?.status).toBe(200);
  expect(body.data.find((m) => m.state === state)).toMatchObject({
    externalStatus: STATUS_IDS[status],
    externalStatusName: status,
    source: "project",
  });
});
