// Steps de RF-004 (projetos e repositórios), feature 003.
// Rodam com os adapters fake (INTEGRATIONS_PROVIDER=fake): ao conectar o GitHub, o fake semeia repositórios
// fixos com e sem CLAUDE.md (ver o .feature). O push é simulado como o GitHub faria: uma entrega assinada
// com o segredo de webhook do fake, cujo `after` é um commit conhecido do fake (o estado do fake vive no
// processo da API; o teste não mexe nele).
import { createHmac, randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { FAKE_GITHUB_COMMITS, FAKE_WEBHOOK_SECRETS } from "@issue-pilot/integrations";
import { apiUrl } from "../../e2e/urls.js";
import { Given, Then, When, type World } from "./fixtures.js";
import { openHealthScreen } from "./saude.steps.js";

interface ProjectBody {
  id: string;
  name: string;
}

interface AvailableRepo {
  externalId: string;
  fullName: string;
  defaultBranch: string;
  linkedProjectId: string | null;
}

/** Pessoa que age na tela: a do cenário ou, sem ela, o Tenant Admin. */
async function actor(world: World, page: Page) {
  if (!world.me) {
    world.me = world.meTenant!.people.admin!;
    await world.signIn(page, world.me);
  }
  return world.me;
}

async function createProjectViaApi(world: World, name: string, key: string | null = null) {
  const tenant = world.meTenant!;
  const created = await world.call<ProjectBody>("POST", "/projects", {
    token: tenant.people.admin!.token,
    body: { name, issueTrackerProjectKey: key },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  tenant.projects[name] = created.body.id;
  return created.body.id;
}

async function ensureProject(world: World, name: string) {
  return world.meTenant!.projects[name] ?? createProjectViaApi(world, name);
}

async function ensureGithub(world: World) {
  if (world.data.installationId) return;
  const { resultado, params } = await world.connectIntegration(world.meTenant!, "github");
  expect(resultado).toBe("conectado");
  world.data.installationId = params.get("installation_id");
}

async function availableRepo(world: World, fullName: string): Promise<AvailableRepo> {
  const listed = await world.call<{ data: AvailableRepo[] }>(
    "GET",
    "/integrations/git/repositories",
    {
      token: world.meTenant!.people.admin!.token,
    },
  );
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  const repo = listed.body.data.find((r) => r.fullName === fullName);
  expect(repo, `${fullName} não está na instalação do fake`).toBeDefined();
  return repo!;
}

async function linkViaApi(world: World, fullName: string, project: string) {
  const projectId = await ensureProject(world, project);
  const repo = await availableRepo(world, fullName);
  const linked = await world.call<{ id: string; claudeMd: { status: string } }>(
    "POST",
    `/projects/${projectId}/repositories`,
    { token: world.meTenant!.people.admin!.token, body: { externalId: repo.externalId } },
  );
  expect(linked.status, JSON.stringify(linked.body)).toBe(201);
  return linked.body;
}

const projectRegion = (page: Page, project: string) =>
  page.getByRole("region", { name: project, exact: true });

const repositoryRow = (scope: Page | Locator, fullName: string) =>
  scope.getByRole("row").filter({ hasText: fullName });

async function openProjects(page: Page) {
  await page.goto("/projetos");
  await expect(
    page.getByRole("heading", { level: 1, name: "Projetos e repositórios" }),
  ).toBeVisible();
}

async function createProjectInBrowser(page: Page, name: string, key?: string) {
  await openProjects(page);
  // O estado vazio repete o botão do cabeçalho (mockup aprovado): usa o do cabeçalho.
  await page.getByRole("button", { name: "Novo projeto" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Novo projeto" });
  await dialog.getByLabel("Nome", { exact: true }).fill(name);
  if (key) await dialog.getByLabel("Chave do Jira").fill(key);
  await dialog.getByRole("button", { name: "Criar projeto" }).click();
}

async function openLinkDialog(page: Page, project: string) {
  await openProjects(page);
  await projectRegion(page, project).getByRole("button", { name: "Vincular repositório" }).click();
  return page.getByRole("dialog", { name: "Vincular repositório" });
}

async function linkInBrowser(world: World, page: Page, fullName: string, project: string) {
  await actor(world, page);
  await ensureProject(world, project);
  const dialog = await openLinkDialog(page, project);
  await dialog.getByRole("radio", { name: fullName }).check();
  await dialog.getByRole("button", { name: "Vincular", exact: true }).click();
  // O diálogo fecha quando a API confirma o vínculo (senão a navegação seguinte cortaria a ação).
  await expect(dialog).toBeHidden();
  world.data.repository = fullName;
  world.data.project = project;
}

async function expectBadge(page: Page, world: World, text: string) {
  await openProjects(page);
  const row = repositoryRow(
    projectRegion(page, world.data.project as string),
    world.data.repository as string,
  );
  await expect(row.getByText(text, { exact: true })).toBeVisible();
  return row;
}

// ── Papéis ──
Given("que sou Developer", async ({ world, page }) => {
  world.me = await world.addPerson(world.meTenant!, "dev", "developer");
  await world.signIn(page, world.me);
});

Given("que sou Developer com papel só em {string}", async ({ world, page }, project: string) => {
  await createProjectViaApi(world, project);
  await createProjectViaApi(world, "Checkout");
  world.me = await world.addPerson(world.meTenant!, "dev", "developer", project);
  await world.signIn(page, world.me);
});

// ── Projetos ──
When(
  "crio o projeto {string} com a chave Jira {string}",
  async ({ world, page }, name: string, key: string) => {
    await actor(world, page);
    await createProjectInBrowser(page, name, key);
    world.data.project = name;
  },
);

Then("o projeto aparece na lista", async ({ world, page }) => {
  await expect(projectRegion(page, world.data.project as string)).toBeVisible();
});

Given("o projeto {string}", async ({ world }, name: string) => {
  await createProjectViaApi(world, name);
});

Given("o projeto {string} com a chave {string}", async ({ world }, name: string, key: string) => {
  await createProjectViaApi(world, name, key);
});

When("crio outro projeto {string}", async ({ world, page }, name: string) => {
  await actor(world, page);
  await createProjectInBrowser(page, name);
});

When("crio {string} com a chave {string}", async ({ world, page }, name: string, key: string) => {
  await actor(world, page);
  await createProjectInBrowser(page, name, key);
});

When(/^chamo POST \/projects$/, async ({ world }) => {
  await world.call("POST", "/projects", {
    token: world.me!.token,
    body: { name: `Projeto ${world.runId}` },
  });
});

Then("vejo apenas {string}", async ({ world, page }, project: string) => {
  expect(world.last?.status).toBe(200);
  const { data } = world.last!.body as { data: ProjectBody[] };
  expect(data.map((p) => p.name)).toEqual([project]);
  await openProjects(page);
  await expect(projectRegion(page, project)).toBeVisible();
  await expect(page.getByRole("region", { name: "Checkout", exact: true })).toHaveCount(0);
});

// ── Repositórios ──
Given(
  "o GitHub conectado e {string} com CLAUDE.md contendo as seções obrigatórias",
  async ({ world }, fullName: string) => {
    expect(fullName).toBe("acme/payments");
    await ensureGithub(world);
  },
);

Given("{string} sem CLAUDE.md na raiz", async ({ world }, fullName: string) => {
  expect(fullName).toBe("acme/legacy");
  await ensureGithub(world);
});

Given(
  "{string} com CLAUDE.md sem a seção de exemplos de referência",
  async ({ world }, fullName: string) => {
    expect(fullName).toBe("acme/web");
    await ensureGithub(world);
  },
);

When(
  "vinculo {string} ao projeto {string}",
  async ({ world, page }, fullName: string, project: string) => {
    await linkInBrowser(world, page, fullName, project);
  },
);

When("vinculo {string}", async ({ world, page }, fullName: string) => {
  await linkInBrowser(world, page, fullName, "Pagamentos");
});

Then("o repositório aparece com o selo {string}", async ({ world, page }, badge: string) => {
  await expectBadge(page, world, badge);
});

Then(
  "o repositório aparece com {string} como pendência bloqueante",
  async ({ world, page }, badge: string) => {
    const row = await expectBadge(page, world, badge);
    await expect(row.getByText(/bloqueante/i)).toBeVisible();
  },
);

Then("o repositório aparece com {string}", async ({ world, page }, badge: string) => {
  await expectBadge(page, world, badge);
});

Given("{string} com {string}", async ({ world }, fullName: string, badge: string) => {
  expect([fullName, badge]).toEqual(["acme/legacy", "CLAUDE.md ausente"]);
  await ensureGithub(world);
  const linked = await linkViaApi(world, fullName, "Pagamentos");
  expect(linked.claudeMd.status).toBe("missing");
  world.data.repository = fullName;
  world.data.project = "Pagamentos";
});

When("alguém faz push de um CLAUDE.md válido no branch padrão", async ({ world }) => {
  const repo = await availableRepo(world, world.data.repository as string);
  const body = JSON.stringify({
    ref: `refs/heads/${repo.defaultBranch}`,
    before: "0".repeat(40),
    after: FAKE_GITHUB_COMMITS.legacyValidClaudeMd,
    repository: {
      id: Number(repo.externalId),
      full_name: repo.fullName,
      default_branch: repo.defaultBranch,
    },
    installation: { id: Number(world.data.installationId) },
  });
  const signature = createHmac("sha256", FAKE_WEBHOOK_SECRETS.github).update(body).digest("hex");
  const response = await world.request.fetch(`${apiUrl}/webhooks/github`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": `sha256=${signature}`,
    },
    data: body,
    failOnStatusCode: false,
  });
  expect(response.status()).toBe(202);
});

Then("o repositório passa a {string} sem ação manual", async ({ world, page }, badge: string) => {
  await actor(world, page);
  await expectBadge(page, world, badge);
});

Given("{string} vinculado a {string}", async ({ world }, fullName: string, project: string) => {
  await ensureGithub(world);
  await linkViaApi(world, fullName, project);
});

When("tento vinculá-lo a {string}", async ({ world, page }, project: string) => {
  await actor(world, page);
  await ensureProject(world, project);
  const dialog = await openLinkDialog(page, project);
  await dialog.getByRole("radio", { name: "acme/payments" }).check();
  await dialog.getByRole("button", { name: "Vincular", exact: true }).click();
});

Given("que o GitHub não está conectado", async ({ world }) => {
  const listed = await world.call<{ data: Array<{ provider: string; status: string }> }>(
    "GET",
    "/integrations",
    { token: world.meTenant!.people.admin!.token },
  );
  expect(
    listed.body.data.filter((i) => i.provider === "github" && i.status === "connected"),
  ).toEqual([]);
});

When("abro {string}", async ({ world, page }, button: string) => {
  // Feature 008: a tela Início é a Saúde da configuração.
  if (button === "Saúde da configuração") return openHealthScreen(world, page);
  expect(button).toBe("Vincular repositório");
  await actor(world, page);
  await ensureProject(world, "Pagamentos");
  await openLinkDialog(page, "Pagamentos");
});

Then("vejo {string} com link para Integrações", async ({ page }, text: string) => {
  const dialog = page.getByRole("dialog", { name: "Vincular repositório" });
  await expect(dialog.getByText(text, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Integrações" })).toHaveAttribute(
    "href",
    "/integracoes",
  );
});
