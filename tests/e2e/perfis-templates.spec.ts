// T26 (feature 004) — telas Perfil da empresa e Templates de tarefa e a seção Perfil do projeto (mockups
// aprovados em design/telas/). Os cenários da spec ficam no aceite (RF-007 e RF-008); aqui, acessibilidade,
// visão só leitura, sobreposição por projeto, perfil por repositório e projeto arquivado.
import AxeBuilder from "@axe-core/playwright";
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { World, type TenantFixture } from "../support/world.js";

let db: DbClient;
let sql: postgres.Sql;

test.beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
  sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
});

test.afterAll(async () => {
  await db.close();
  await sql.end();
});

async function expectNoSeriousViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, `${label}: ${serious.map((v) => `${v.id}: ${v.help}`).join("; ")}`).toEqual([]);
}

interface Available {
  externalId: string;
  fullName: string;
}

/** Tenant com o projeto Pagamentos e, se pedido, o GitHub conectado (fake) com repositórios vinculados. */
async function setup(world: World, linked: string[] = []) {
  const tenant = await world.createTenant("Acme");
  const admin = tenant.people.admin!.token;
  const created = await world.call<{ id: string }>("POST", "/projects", {
    token: admin,
    body: { name: "Pagamentos" },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  tenant.projects.Pagamentos = created.body.id;
  if (linked.length > 0) {
    expect((await world.connectIntegration(tenant, "github")).resultado).toBe("conectado");
    const available = await world.call<{ data: Available[] }>(
      "GET",
      "/integrations/git/repositories",
      { token: admin },
    );
    for (const fullName of linked) {
      const repo = available.body.data.find((r) => r.fullName === fullName)!;
      const res = await world.call("POST", `/projects/${created.body.id}/repositories`, {
        token: admin,
        body: { externalId: repo.externalId },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
  }
  return tenant;
}

const BUG_FIELDS = [
  { key: "passos", label: "Passos para reproduzir", required: true, help: "Descreva o caminho." },
  { key: "ambiente", label: "Ambiente", required: false },
];

async function tenantTemplate(world: World, tenant: TenantFixture, issueType = "bug") {
  const res = await world.call<{ id: string }>("POST", "/issue-templates", {
    token: tenant.people.admin!.token,
    body: { issueType, fields: BUG_FIELDS },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}

const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

async function openProfileSection(page: Page, project = "Pagamentos") {
  await page.goto("/projetos");
  await expect(heading(page, "Projetos e repositórios")).toBeVisible();
  const card = region(page, project);
  await card.getByRole("button", { name: "Perfil do projeto", exact: true }).click();
  return card;
}

async function openTemplates(page: Page, project?: string) {
  await page.goto("/templates-de-tarefa");
  await expect(heading(page, "Templates de tarefa")).toBeVisible();
  if (project) {
    await page.getByLabel("Escopo").selectOption({ label: `Projeto ${project}` });
    await page.waitForURL(/projeto=/);
    await expect(page.getByLabel("Escopo")).toHaveValue(/.+/);
  }
}

test("acessibilidade: sem violações sérias nas telas da 004 (claro e escuro)", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world, ["acme/payments", "acme/web"]);
  const admin = tenant.people.admin!;
  await world.call("PUT", "/company-profile", {
    token: admin.token,
    body: {
      companyDescription: "Fintech de repasses",
      domainGlossary: [{ term: "Repasse", definition: "Transferência ao lojista" }],
      definitionOfDone: [{ criterion: "Documentação atualizada" }],
    },
  });
  await world.call("PUT", `/projects/${tenant.projects.Pagamentos}/profile`, {
    token: admin.token,
    body: { stack: "Go 1.23", testCommand: "go test ./..." },
  });
  await tenantTemplate(world, tenant);
  await world.signIn(page, admin);

  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);

    await page.goto("/perfil-da-empresa");
    await expect(heading(page, "Perfil da empresa")).toBeVisible();
    await expect(page.getByLabel("Termo", { exact: true })).toHaveValue("Repasse");
    await expectNoSeriousViolations(page, `perfil da empresa (${scheme})`);

    await openTemplates(page);
    await expect(region(page, "Bug").getByText("Versão 1")).toBeVisible();
    await expectNoSeriousViolations(page, `templates (${scheme})`);
    await region(page, "Bug").getByRole("button", { name: "Editar" }).click();
    await expect(page.getByRole("dialog", { name: "Editar template de Bug" })).toBeVisible();
    await expectNoSeriousViolations(page, `editor de template (${scheme})`);
    await page.keyboard.press("Escape");

    const card = await openProfileSection(page);
    await expect(card.getByRole("listitem").filter({ hasText: "acme/web" })).toBeVisible();
    await expectNoSeriousViolations(page, `perfil do projeto (${scheme})`);
    await card.getByRole("button", { name: "Personalizar perfil de acme/web" }).click();
    await expect(page.getByRole("dialog", { name: "Perfil do repositório" })).toBeVisible();
    await expectNoSeriousViolations(page, `perfil do repositório (${scheme})`);
    await page.keyboard.press("Escape");
  }
});

test("quem não edita vê só leitura: perfil da empresa, perfil do projeto e menu", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world, ["acme/payments"]);
  await world.call("PUT", "/company-profile", {
    token: tenant.people.admin!.token,
    body: { prStandard: "Título no imperativo" },
  });
  await world.call("PUT", `/projects/${tenant.projects.Pagamentos}/profile`, {
    token: tenant.people.admin!.token,
    body: { stack: "Go 1.23" },
  });
  const dev = await world.addPerson(tenant, "dev", "developer");
  await world.signIn(page, dev);

  // Fora do menu, mas o endereço direto mostra os dados para leitura.
  await page.goto("/perfil-da-empresa");
  await expect(heading(page, "Perfil da empresa")).toBeVisible();
  await expect(page.getByText("Só PO e Tenant Admin editam o perfil da empresa.")).toBeVisible();
  await expect(page.getByText("Título no imperativo")).toBeVisible();
  await expect(page.getByRole("button", { name: "Salvar perfil" })).toHaveCount(0);
  const menu = page.getByRole("navigation", { name: "Menu principal" });
  await expect(menu.getByRole("link", { name: "Projetos" })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Perfil da empresa" })).toHaveCount(0);
  await expect(menu.getByRole("link", { name: "Templates de tarefa" })).toHaveCount(0);

  const card = await openProfileSection(page);
  await expect(card.getByText("Go 1.23")).toBeVisible();
  await expect(card.getByText("Usa o perfil do projeto")).toBeVisible();
  await expect(card.getByRole("button", { name: "Editar perfil" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /Personalizar perfil/ })).toHaveCount(0);
});

test("template: personalizar num projeto e voltar ao padrão da empresa", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world);
  await tenantTemplate(world, tenant);
  const po = await world.addPerson(tenant, "po", "po");
  await world.signIn(page, po);

  await openTemplates(page, "Pagamentos");
  const card = region(page, "Bug");
  await expect(card.getByText("Padrão da empresa")).toBeVisible();
  await card.getByRole("button", { name: "Personalizar neste projeto" }).click();
  const dialog = page.getByRole("dialog", { name: "Novo template" });
  await expect(dialog.getByLabel("Tipo de tarefa")).toHaveValue("bug");
  await dialog.getByRole("group", { name: "Campo 2" }).getByLabel("Obrigatório").check();
  await dialog.getByRole("button", { name: "Salvar template" }).click();
  await expect(toast(page, "Template salvo.")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(card.getByText("Próprio do projeto")).toBeVisible();
  await expect(card.getByText("Versão 1")).toBeVisible();

  await card.getByRole("button", { name: "Usar o padrão da empresa" }).click();
  const confirm = page.getByRole("dialog", { name: "Remover o template de Bug?" });
  await expect(confirm).toContainText("O projeto Pagamentos volta a usar o template de Bug");
  await confirm.getByRole("button", { name: "Usar o padrão" }).click();
  await expect(toast(page, "Template removido.")).toBeVisible();
  await expect(card.getByText("Padrão da empresa")).toBeVisible();
  await expect(card.getByText("Próprio do projeto")).toHaveCount(0);

  // O padrão da empresa não foi tocado.
  await openTemplates(page);
  await expect(region(page, "Bug").getByText("Versão 1")).toBeVisible();
});

test("template: rótulo repetido mostra o texto da spec no campo", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world);
  const po = await world.addPerson(tenant, "po", "po");
  await world.signIn(page, po);

  await openTemplates(page);
  await page.getByRole("button", { name: "Novo template" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Novo template" });
  for (const [index, label] of ["Critérios de aceite", "critérios de ACEITE"].entries()) {
    await dialog.getByRole("button", { name: "Adicionar campo" }).click();
    const field = dialog.getByRole("group", { name: `Campo ${index + 1}` });
    await field.getByLabel("Rótulo", { exact: true }).fill(label);
    await field.getByLabel("Chave", { exact: true }).fill(`criterios_${index + 1}`);
  }
  await dialog.getByRole("button", { name: "Salvar template" }).click();
  await expect(
    dialog.getByRole("alert").filter({ hasText: "Cada campo precisa de um rótulo único." }),
  ).toBeVisible();
  await expect(dialog.getByRole("group", { name: "Campo 2" }).getByLabel("Rótulo")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
});

test("Tech Lead restrito a um projeto: consulta o padrão da empresa e edita só o do projeto", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world);
  await tenantTemplate(world, tenant);
  const lead = await world.addPerson(tenant, "lead", "tech_lead", "Pagamentos");
  await world.signIn(page, lead);

  await openTemplates(page);
  await expect(page.getByText("Você pode consultar o padrão da empresa.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Novo template" })).toHaveCount(0);
  await expect(region(page, "Bug").getByRole("button", { name: "Editar" })).toHaveCount(0);
  await expect(region(page, "Bug").getByRole("button", { name: "Copiar modelo" })).toBeVisible();

  await openTemplates(page, "Pagamentos");
  await expect(page.getByRole("button", { name: "Novo template" })).toBeVisible();
  await expect(
    region(page, "Bug").getByRole("button", { name: "Personalizar neste projeto" }),
  ).toBeVisible();
});

test("repositório com perfil próprio volta ao perfil do projeto", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world, ["acme/web"]);
  const admin = tenant.people.admin!;
  await world.call("PUT", `/projects/${tenant.projects.Pagamentos}/profile`, {
    token: admin.token,
    body: { stack: "Go 1.23", testCommand: "go test ./..." },
  });
  const repos = await world.call<{ data: Array<{ id: string }> }>(
    "GET",
    `/projects/${tenant.projects.Pagamentos}/repositories`,
    { token: admin.token },
  );
  await world.call("PUT", `/repositories/${repos.body.data[0]!.id}/profile`, {
    token: admin.token,
    body: { stack: "Next.js", testCommand: "pnpm test" },
  });
  await world.signIn(page, admin);

  const card = await openProfileSection(page);
  const item = card.getByRole("listitem").filter({ hasText: "acme/web" });
  await expect(item.getByText("Perfil próprio")).toBeVisible();
  await expect(item).toContainText("Next.js");
  await item.getByRole("button", { name: "Usar o perfil do projeto em acme/web" }).click();
  await expect(toast(page, "O repositório voltou a usar o perfil do projeto.")).toBeVisible();
  await expect(item.getByText("Usa o perfil do projeto")).toBeVisible();
  await expect(item.getByRole("button", { name: "Personalizar perfil de acme/web" })).toBeVisible();
});

test("projeto arquivado: sem as ações de perfil e fora do seletor de templates", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world, ["acme/payments"]);
  const admin = tenant.people.admin!;
  await world.call("PUT", `/projects/${tenant.projects.Pagamentos}/profile`, {
    token: admin.token,
    body: { stack: "Go 1.23" },
  });
  const archived = await world.call("PATCH", `/projects/${tenant.projects.Pagamentos}`, {
    token: admin.token,
    body: { name: "Pagamentos", archived: true },
  });
  expect(archived.status).toBe(200);
  await world.signIn(page, admin);

  await page.goto("/projetos");
  await page.getByLabel("Mostrar arquivados").check();
  const card = region(page, "Pagamentos");
  await card.getByRole("button", { name: "Perfil do projeto", exact: true }).click();
  await expect(card.getByText("Go 1.23")).toBeVisible();
  await expect(card.getByText("Desarquive o projeto para editar o perfil.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Editar perfil" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /Personalizar perfil/ })).toHaveCount(0);

  await openTemplates(page);
  await expect(page.getByLabel("Escopo").getByRole("option")).toHaveText(["Padrão da empresa"]);
});
