// T18 — tela Usuários e papéis + Configurações da pipeline (mockup aprovado em design/telas/usuarios-e-papeis.html).
import AxeBuilder from "@axe-core/playwright";
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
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

async function setup(page: Page, request: APIRequestContext) {
  const world = new World(request, db, sql);
  const tenant: TenantFixture = await world.createTenant("Acme");
  const bia = await world.addPerson(tenant, "bia", "developer");
  await world.signIn(page, tenant.people.admin!);
  await page.goto("/usuarios");
  await expect(page.getByRole("heading", { level: 1, name: "Usuários e papéis" })).toBeVisible();
  return { world, tenant, bia };
}

const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });

test("lista as pessoas do tenant com papéis e status", async ({ page, request }) => {
  const { tenant, bia } = await setup(page, request);
  const people = page.getByRole("region", { name: "Pessoas" });
  await expect(
    people.getByRole("row", { name: new RegExp(tenant.people.admin!.email) }),
  ).toContainText("Tenant Admin");
  await expect(people.getByRole("row", { name: new RegExp(bia.email) })).toContainText("Developer");
  await expect(people.getByRole("row", { name: new RegExp(bia.email) })).toContainText("Ativo");
});

test("convidar pessoa: mensagem de sucesso e convite na lista de pendentes", async ({
  page,
  request,
}) => {
  const { tenant } = await setup(page, request);
  const email = `caio@${tenant.slug}.test`;
  await page.getByRole("button", { name: "Convidar pessoa" }).click();
  const dialog = page.getByRole("dialog", { name: "Convidar pessoa" });
  await expect(
    dialog.getByText(
      "O papel define o que a pessoa pode ver e fazer. Restrinja a um projeto se ela não precisar do tenant inteiro.",
    ),
  ).toBeVisible();
  await dialog.getByLabel("E-mail corporativo").fill(email);
  await dialog.getByLabel("Papel").selectOption({ label: "PO / PM" });
  await expect(dialog.getByLabel("Projeto")).toHaveValue("");
  await dialog.getByRole("button", { name: "Enviar convite" }).click();
  await expect(toast(page, `Convite enviado para ${email}.`)).toBeVisible();
  await expect(dialog).toBeHidden();
  const pending = page.getByRole("region", { name: "Convites pendentes" });
  await expect(pending.getByRole("row", { name: new RegExp(email) })).toContainText("PO / PM");
});

test("atribuir papel e remover papel", async ({ page, request }) => {
  const { bia } = await setup(page, request);
  const row = page.getByRole("row", { name: new RegExp(bia.email) });
  await row.getByRole("button", { name: `Mais ações para ${bia.name}` }).click();
  await page.getByRole("menuitem", { name: "Atribuir papel" }).click();
  const dialog = page.getByRole("dialog", { name: "Atribuir papel" });
  await dialog.getByLabel("Papel").selectOption({ label: "Auditor" });
  await dialog.getByRole("button", { name: "Salvar" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText("Auditor");

  await row.getByRole("button", { name: "Remover papel Auditor" }).click();
  await expect(row).not.toContainText("Auditor");
});

test("desativar e reativar usuário", async ({ page, request }) => {
  const { bia } = await setup(page, request);
  const row = page.getByRole("row", { name: new RegExp(bia.email) });
  await row.getByRole("button", { name: `Mais ações para ${bia.name}` }).click();
  await page.getByRole("menuitem", { name: "Desativar" }).click();
  await expect(row).toContainText("Desativado");
  await row.getByRole("button", { name: "Reativar" }).click();
  await expect(row).toContainText("Ativo");
});

test("a conta do Jira é só leitura: diz se está vinculada, sem o id e sem ação (feature 016)", async ({
  page,
  request,
}) => {
  const { world, tenant, bia } = await setup(page, request);
  const row = page.getByRole("row", { name: new RegExp(bia.email) });
  await expect(row.getByText("Não vinculada", { exact: true })).toBeVisible();
  await world.connectJira(tenant);
  expect(await world.linkJiraAccount(bia, "fake-link-ok.acc-bia")).toBe("vinculada");
  await page.reload();
  await expect(row.getByText("Vinculada", { exact: true })).toBeVisible();
  await expect(page.getByText(/acc-bia/)).toHaveCount(0);
  await row.getByRole("button", { name: `Mais ações para ${bia.name}` }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Atribuir papel",
    "Dispositivos",
    "Desativar",
  ]);
});

test("revogar convite", async ({ page, request }) => {
  const { world, tenant } = await setup(page, request);
  const email = `davi@${tenant.slug}.test`;
  await world.call("POST", "/invitations", {
    token: tenant.people.admin!.token,
    body: { email, roles: [{ roleKey: "auditor" }] },
  });
  await page.reload();
  const pending = page.getByRole("region", { name: "Convites pendentes" });
  const row = pending.getByRole("row", { name: new RegExp(email) });
  await row.getByRole("button", { name: "Revogar convite" }).click();
  await expect(row).toBeHidden();
  await expect(pending.getByText("Nenhum convite pendente.")).toBeVisible();
});

test("configurações da pipeline: salvar e limite inválido", async ({ page, request }) => {
  await setup(page, request);
  const section = page.getByRole("region", { name: "Configurações da pipeline" });
  const limit = section.getByLabel(
    "Tentativas automáticas de correção antes de escalar para o dev",
  );
  await expect(limit).toHaveValue("3");
  await expect(section.getByRole("radio", { name: "Só o PO" })).toBeChecked();

  await limit.fill("11");
  await section.getByRole("button", { name: "Salvar" }).click();
  await expect(section.getByText("O limite precisa estar entre 1 e 10.")).toBeVisible();

  await limit.fill("5");
  await section.getByRole("radio", { name: "PO ou Tech Lead" }).check();
  await section.getByRole("button", { name: "Salvar" }).click();
  await expect(toast(page, "Configurações salvas.")).toBeVisible();
  await page.reload();
  await expect(
    section.getByLabel("Tentativas automáticas de correção antes de escalar para o dev"),
  ).toHaveValue("5");
  await expect(section.getByRole("radio", { name: "PO ou Tech Lead" })).toBeChecked();
});

test("Tech Lead não acessa a tela", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  const lead = await world.addPerson(tenant, "lead", "tech_lead");
  await world.signIn(page, lead);
  await page.goto("/usuarios");
  await expect(page.getByRole("heading", { level: 1, name: "Usuários e papéis" })).toHaveCount(0);
  await expect(page.getByText("Você não tem permissão para esta ação.")).toBeVisible();
});

for (const theme of ["light", "dark"] as const) {
  test(`acessibilidade (axe) sem violações sérias — tema ${theme === "light" ? "claro" : "escuro"}`, async ({
    page,
    request,
  }) => {
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    const { world, tenant } = await setup(page, request);
    await world.call("POST", "/invitations", {
      token: tenant.people.admin!.token,
      body: { email: `eva@${tenant.slug}.test`, roles: [{ roleKey: "auditor" }] },
    });
    await page.reload();
    for (const state of ["página", "diálogo"]) {
      if (state === "diálogo") await page.getByRole("button", { name: "Convidar pessoa" }).click();
      const results = await new AxeBuilder({ page }).analyze();
      const serious = results.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      );
      expect(serious, `${state}: ${serious.map((v) => `${v.id}: ${v.help}`).join("; ")}`).toEqual(
        [],
      );
    }
  });
}

// T25 (feature 003): papel restrito mostra o nome do projeto; o campo Projeto oferece só os ativos.
test("papel restrito mostra o nome do projeto; arquivado some do campo Projeto", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme", { projects: ["Pagamentos", "Legado"] });
  const dev = await world.addPerson(tenant, "dev", "developer", "Pagamentos");
  const archived = await world.call("PATCH", `/projects/${tenant.projects.Legado}`, {
    token: tenant.people.admin!.token,
    body: { name: "Legado", archived: true },
  });
  expect(archived.status).toBe(200);
  await world.signIn(page, tenant.people.admin!);
  await page.goto("/usuarios");

  const row = page
    .getByRole("region", { name: "Pessoas" })
    .getByRole("row", { name: new RegExp(dev.email) });
  await expect(row).toContainText("Developer· Pagamentos");
  await expect(
    row.getByRole("button", { name: "Remover papel Developer em Pagamentos" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Convidar pessoa" }).click();
  const projeto = page.getByRole("dialog", { name: "Convidar pessoa" }).getByLabel("Projeto");
  await expect(projeto.getByRole("option")).toHaveText(["Tenant inteiro", "Pagamentos"]);
});
