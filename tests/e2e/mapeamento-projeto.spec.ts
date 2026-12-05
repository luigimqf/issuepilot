// T24 (feature 003) — seletor de escopo no Mapeamento de status (mockup aprovado em
// design/telas/mapeamento-de-status.html, prévia "Por projeto"): o projeto sobrepõe só alguns estados.
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { expect, test, type Page } from "@playwright/test";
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

const row = (page: Page, state: string) =>
  page.getByRole("row", { name: new RegExp(`\\(${state}\\)`) });

test("sobrepõe um estado no projeto, mostra a origem e volta ao padrão", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme", { projects: ["Pagamentos"] });
  const projectId = tenant.projects.Pagamentos!;
  await world.signIn(page, tenant.people.admin!);
  await page.goto("/mapeamento-de-status");

  await page.getByLabel("Escopo").selectOption({ label: "Projeto: Pagamentos" });
  await expect(page).toHaveURL(new RegExp(`projeto=${projectId}`));
  await expect(
    page.getByText("Estados sem configuração própria seguem o padrão da empresa."),
  ).toBeVisible();

  const done = row(page, "done");
  await expect(done).toContainText("Padrão da empresa");
  await expect(done.getByRole("textbox")).toBeDisabled();
  await done.getByRole("button", { name: "Personalizar" }).click();
  await done.getByRole("textbox").fill("pag:entregue");
  await done.getByRole("textbox").press("Enter");
  await page.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Mapeamento salvo." })).toBeVisible();

  await page.reload();
  await expect(row(page, "done")).toContainText("Definido no projeto");
  await expect(row(page, "done")).toContainText("pag:entregue");
  await expect(row(page, "ready")).toContainText("Padrão da empresa");
  const api = await world.call<{
    data: Array<{ state: string; source: string; labels: string[] }>;
  }>("GET", `/status-mappings?projectId=${projectId}`, { token: tenant.people.admin!.token });
  expect(api.body.data.find((m) => m.state === "done")).toMatchObject({ source: "project" });

  await row(page, "done")
    .getByRole("button", { name: /Voltar ao padrão em/ })
    .click();
  await page.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Mapeamento salvo." })).toBeVisible();
  await page.reload();
  await expect(row(page, "done")).toContainText("Padrão da empresa");
  await expect(row(page, "done")).not.toContainText("pag:entregue");

  // O padrão da empresa continua intocado.
  await page.getByLabel("Escopo").selectOption({ label: "Padrão da empresa" });
  await expect(row(page, "done")).toContainText("ip:done");
  await expect(row(page, "done").getByRole("textbox")).toBeEnabled();
});
