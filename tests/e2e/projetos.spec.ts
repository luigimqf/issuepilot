// T26 (feature 003) — tela Projetos e repositórios (mockup aprovado em design/telas/projetos.html). Os
// cenários da spec ficam no aceite (RF-004); aqui, acessibilidade, visão só leitura e as ações da lista.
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

/** Tenant com Pagamentos (PAG), o GitHub conectado (fake) e os repositórios pedidos vinculados a Pagamentos. */
async function setup(world: World, linked: string[] = []) {
  const tenant = await world.createTenant("Acme");
  const admin = tenant.people.admin!.token;
  const created = await world.call<{ id: string }>("POST", "/projects", {
    token: admin,
    body: { name: "Pagamentos", issueTrackerProjectKey: `P${world.runId.slice(-6).toUpperCase()}` },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  tenant.projects.Pagamentos = created.body.id;
  expect((await world.connectIntegration(tenant, "github")).resultado).toBe("conectado");
  if (linked.length > 0) {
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

const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });

async function open(page: Page) {
  await page.goto("/projetos");
  await expect(
    page.getByRole("heading", { level: 1, name: "Projetos e repositórios" }),
  ).toBeVisible();
}

test("acessibilidade: sem violações sérias (lista, formulário e vínculo; claro e escuro)", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world, ["acme/payments", "acme/legacy", "acme/web"]);
  await world.signIn(page, tenant.people.admin!);
  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
    await open(page);
    await expect(region(page, "Pagamentos").getByRole("row")).toHaveCount(4);
    await expectNoSeriousViolations(page, `lista (${scheme})`);

    await page.getByRole("button", { name: "Novo projeto" }).first().click();
    await expect(page.getByRole("dialog", { name: "Novo projeto" })).toBeVisible();
    await expectNoSeriousViolations(page, `formulário (${scheme})`);
    await page.keyboard.press("Escape");

    await region(page, "Pagamentos").getByRole("button", { name: "Vincular repositório" }).click();
    const dialog = page.getByRole("dialog", { name: "Vincular repositório" });
    await expect(dialog.getByRole("radio", { name: "acme/checkout" })).toBeVisible();
    await expect(dialog).toContainText("Vinculado a Pagamentos");
    await expectNoSeriousViolations(page, `vínculo (${scheme})`);
    await page.keyboard.press("Escape");
  }
});

for (const role of ["developer", "po"] as const) {
  test(`${role === "po" ? "PO" : "Developer"} vê projetos e selos, sem ações de gestão`, async ({
    page,
    request,
  }) => {
    const world = new World(request, db, sql);
    const tenant: TenantFixture = await setup(world, ["acme/legacy"]);
    const person = await world.addPerson(tenant, role, role);
    await world.signIn(page, person);
    await open(page);
    const pagamentos = region(page, "Pagamentos");
    await expect(pagamentos.getByText("CLAUDE.md ausente", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Novo projeto" })).toHaveCount(0);
    await expect(pagamentos.getByRole("button", { name: "Vincular repositório" })).toHaveCount(0);
    await expect(pagamentos.getByRole("button", { name: "Editar" })).toHaveCount(0);
    await expect(pagamentos.getByRole("button", { name: /^Desvincular/ })).toHaveCount(0);
  });
}

test("editar, arquivar e desarquivar o projeto", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world, ["acme/payments"]);
  await world.signIn(page, tenant.people.admin!);
  await open(page);

  await region(page, "Pagamentos").getByRole("button", { name: "Editar" }).click();
  const edit = page.getByRole("dialog", { name: "Editar projeto" });
  await edit.getByLabel("Nome", { exact: true }).fill("Pagamentos BR");
  await edit.getByRole("button", { name: "Salvar" }).click();
  await expect(toast(page, "Projeto atualizado.")).toBeVisible();
  await expect(region(page, "Pagamentos BR")).toBeVisible();

  await region(page, "Pagamentos BR").getByRole("button", { name: "Editar" }).click();
  await page
    .getByRole("dialog", { name: "Editar projeto" })
    .getByRole("button", { name: "Arquivar", exact: true })
    .click();
  await expect(toast(page, "Projeto arquivado.")).toBeVisible();
  await expect(region(page, "Pagamentos BR")).toHaveCount(0);

  await page.getByLabel("Mostrar arquivados").check();
  const archived = region(page, "Pagamentos BR");
  await expect(archived.getByText("Arquivado", { exact: true })).toBeVisible();
  await expect(archived).toContainText("Projeto arquivado: os repositórios continuam vinculados");
  await expect(archived.getByRole("row").filter({ hasText: "acme/payments" })).toBeVisible();
  await archived.getByRole("button", { name: "Desarquivar" }).click();
  await expect(toast(page, "Projeto desarquivado.")).toBeVisible();
  await page.getByLabel("Mostrar arquivados").uncheck();
  await expect(region(page, "Pagamentos BR").getByText("Arquivado", { exact: true })).toHaveCount(
    0,
  );
});

test("desvincular pede confirmação; revalidar mostra o aviso", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await setup(world, ["acme/payments", "acme/legacy"]);
  await world.signIn(page, tenant.people.admin!);
  await open(page);
  const pagamentos = region(page, "Pagamentos");

  await pagamentos.getByRole("button", { name: "Revalidar o CLAUDE.md de acme/payments" }).click();
  await expect(toast(page, "CLAUDE.md verificado.")).toBeVisible();

  await pagamentos.getByRole("button", { name: "Desvincular acme/legacy" }).click();
  const confirm = page.getByRole("dialog", { name: "Desvincular acme/legacy?" });
  await expect(confirm).toContainText("O repositório deixa de ser usado pelo projeto Pagamentos.");
  await confirm.getByRole("button", { name: "Cancelar" }).click();
  await expect(pagamentos.getByRole("row").filter({ hasText: "acme/legacy" })).toBeVisible();

  await pagamentos.getByRole("button", { name: "Desvincular acme/legacy" }).click();
  await page
    .getByRole("dialog", { name: "Desvincular acme/legacy?" })
    .getByRole("button", { name: "Desvincular", exact: true })
    .click();
  await expect(toast(page, "Repositório desvinculado.")).toBeVisible();
  await expect(pagamentos.getByRole("row").filter({ hasText: "acme/legacy" })).toHaveCount(0);
  await expect(pagamentos.getByRole("row").filter({ hasText: "acme/payments" })).toBeVisible();
});
