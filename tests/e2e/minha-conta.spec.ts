// Feature 016 — tela Minha conta e bloco Primeiros passos do Início (mockups aprovados em
// design/telas/minha-conta.html e design/telas/inicio.html). Os fluxos estão em tests/acceptance (RF-029 e RF-030);
// aqui ficam os estados que os cenários não mostram, a acessibilidade e a largura estreita.
import AxeBuilder from "@axe-core/playwright";
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { fakeLinkAccountName } from "@issue-pilot/integrations";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import postgres from "postgres";
import { World } from "../support/world.js";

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

async function setup(request: APIRequestContext) {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  const ana = await world.addPerson(tenant, "ana", "developer");
  return { world, tenant, ana };
}

async function expectNoSeriousViolations(page: Page, label: string) {
  // Fora de qualquer botão: o hover do botão primário fica em 4,46:1 (AGENTS.md).
  await page.mouse.move(0, 0);
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, `${label}: ${serious.map((v) => `${v.id}: ${v.help}`).join("; ")}`).toEqual([]);
}

const accounts = (page: Page) => page.getByRole("region", { name: "Contas vinculadas" });
const steps = (page: Page) => page.getByRole("region", { name: "Primeiros passos" });
const open = async (page: Page, query = "") => {
  await page.goto(`/minha-conta${query}`);
  await expect(page.getByRole("heading", { level: 1, name: "Minha conta" })).toBeVisible();
};

test("menu leva a Minha conta; o aviso da volta não se repete ao recarregar", async ({
  page,
  request,
}) => {
  const { world, tenant, ana } = await setup(request);
  await world.connectJira(tenant);
  await world.signIn(page, ana);
  await page.goto("/");
  await page.getByRole("link", { name: "Minha conta", exact: true }).click();
  await expect(page).toHaveURL(/\/minha-conta$/);
  await expect(accounts(page)).toContainText(
    "Você entra na Atlassian com a conta do trabalho. O Issue-Pilot lê só o id e o nome da conta, e não guarda o acesso.",
  );

  await open(page, "?resultado=em_uso");
  const inUse = page.getByText("Esta conta do Jira já está vinculada a outro usuário.");
  await expect(inUse).toBeVisible();
  await expect(page).toHaveURL(/\/minha-conta$/);
  await page.reload();
  await expect(accounts(page)).toBeVisible();
  await expect(inUse).toHaveCount(0);
  // Valor fora do contrato é ignorado.
  await open(page, "?resultado=conectado");
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
});

test("integração com erro: o aviso aparece e a pessoa não sai do console", async ({
  page,
  request,
}) => {
  const { world, tenant, ana } = await setup(request);
  await world.connectIntegration(tenant, "jira", { code: "fake-missing-scopes" });
  await world.signIn(page, ana);
  await open(page);
  await accounts(page).getByRole("button", { name: "Vincular conta do Jira" }).click();
  await expect(
    page.getByText("Não foi possível vincular a conta do Jira. Tente de novo."),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/minha-conta$/);
});

test("vínculo antigo sem nome e Jira desconectado: dá para desvincular, mas não trocar", async ({
  page,
  request,
}) => {
  const { world, tenant, ana } = await setup(request);
  await sql.begin(async (tx) => {
    await tx`select set_config('app.tenant_id', ${tenant.id}, true)`;
    await tx`update users set issue_tracker_account_id = 'acc-antiga' where id = ${ana.id!}`;
  });
  await world.signIn(page, ana);
  await open(page);
  await expect(accounts(page).getByText("Vinculada", { exact: true })).toBeVisible();
  await expect(accounts(page)).toContainText("O Jira ainda não está conectado.");
  await expect(accounts(page).getByRole("button", { name: "Trocar conta" })).toBeDisabled();
  await expect(accounts(page).getByRole("button", { name: "Desvincular" })).toBeEnabled();

  // Cancelar não muda nada.
  await accounts(page).getByRole("button", { name: "Desvincular" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Desvincular a conta do Jira?" });
  await expect(dialog).toContainText(
    "Você continua responsável pelas que já estão no Issue-Pilot.",
  );
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toBeHidden();
  expect(await world.trackerAccountOf(tenant, ana.id!)).toBe("acc-antiga");
});

test("primeiros passos: marcar, levar à tela do passo e fechar com 'Tudo pronto'", async ({
  page,
  request,
}) => {
  const { world, tenant } = await setup(request);
  const po = await world.addPerson(tenant, "po", "po");
  await world.signIn(page, po);
  await page.goto("/");
  await steps(page).getByRole("link", { name: "Abrir Templates de tarefa" }).click();
  await expect(page).toHaveURL(/\/templates-de-tarefa/);
  await page.goto("/");
  const mark = (label: string) =>
    steps(page).getByRole("button", { name: `Marcar como feito: ${label}` });
  await mark("Conferir os templates de tarefa").click();
  await expect(steps(page).getByText("Feito", { exact: true })).toHaveCount(1);
  await page.reload();
  await expect(steps(page).getByText("Feito", { exact: true })).toHaveCount(1);
  await mark("Conhecer Aprovações pendentes").click();
  await expect(
    steps(page).getByText("Tudo pronto. Você já pode usar o Issue-Pilot."),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: tenant.name })).toBeVisible();
  await expect(steps(page)).toHaveCount(0);
});

test("primeiros passos: marcar ou dispensar que falham avisam e mantêm a lista", async ({
  page,
  request,
}) => {
  const { world, tenant } = await setup(request);
  const po = await world.addPerson(tenant, "po", "po");
  await world.signIn(page, po);
  await page.goto("/");
  await expect(steps(page)).toBeVisible();
  // Com a tela aberta, a pessoa é desativada: a API recusa as chamadas seguintes dela.
  const deactivated = await world.call("PATCH", `/users/${po.id}`, {
    token: tenant.people.admin!.token,
    body: { status: "deactivated" },
  });
  expect(deactivated.status).toBe(200);

  await steps(page)
    .getByRole("button", { name: "Marcar como feito: Conferir os templates de tarefa" })
    .click();
  await expect(
    steps(page).getByText("Não foi possível marcar o passo como feito. Tente de novo."),
  ).toBeVisible();
  await expect(steps(page).getByText("Feito", { exact: true })).toHaveCount(0);

  await steps(page).getByRole("button", { name: "Dispensar" }).click();
  await expect(
    steps(page).getByText("Não foi possível dispensar os primeiros passos. Tente de novo."),
  ).toBeVisible();
  await expect(steps(page).getByRole("list")).toBeVisible();
});

test("sem o Jira conectado, o passo da conta explica o que falta", async ({ page, request }) => {
  const { world, ana } = await setup(request);
  await world.signIn(page, ana);
  await page.goto("/");
  await expect(steps(page)).toContainText(
    "O Jira ainda não está conectado. Um Admin precisa conectá-lo em Integrações.",
  );
});

test("sem violações sérias de acessibilidade, nos dois temas", async ({ page, request }) => {
  const { world, tenant, ana } = await setup(request);
  const lead = await world.addPerson(tenant, "lead", "tech_lead");
  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
    await world.signIn(page, lead);
    await page.goto("/");
    await expect(steps(page)).toBeVisible();
    await expectNoSeriousViolations(page, `primeiros passos (${scheme})`);

    await world.signIn(page, ana);
    await open(page, "?resultado=outro_site");
    await expectNoSeriousViolations(page, `outro site (${scheme})`);
    await open(page, "?resultado=cancelado");
    await expectNoSeriousViolations(page, `cancelado (${scheme})`);
    if (scheme === "light") {
      await world.connectJira(tenant);
      expect(await world.linkJiraAccount(ana, "fake-link-ok.acc-ana")).toBe("vinculada");
    }
    await open(page, "?resultado=vinculada");
    await expect(accounts(page)).toContainText(`Vinculada a ${fakeLinkAccountName("acc-ana")}`);
    await expectNoSeriousViolations(page, `vinculada (${scheme})`);
    await accounts(page).getByRole("button", { name: "Desvincular" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await expectNoSeriousViolations(page, `confirmar (${scheme})`);
  }
});

test("em largura de celular não há rolagem horizontal", async ({ page, request }, testInfo) => {
  const { world, tenant, ana } = await setup(request);
  const lead = await world.addPerson(tenant, "lead", "tech_lead");
  await page.setViewportSize({ width: 375, height: 760 });
  const fits = () =>
    page.evaluate(
      "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1",
    );
  await world.signIn(page, lead);
  await page.goto("/");
  await expect(steps(page)).toBeVisible();
  expect(await fits()).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("inicio-375.png"), fullPage: true });
  await world.signIn(page, ana);
  await open(page, "?resultado=outro_site");
  expect(await fits()).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("minha-conta-375.png"), fullPage: true });
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.screenshot({ path: testInfo.outputPath("minha-conta-1200.png"), fullPage: true });
  await page.goto("/");
  await expect(steps(page)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("inicio-1200.png"), fullPage: true });
});
