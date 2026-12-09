// T34 (feature 008) — assistente de onboarding na tela Início (mockup aprovado em
// design/telas/onboarding.html). Os cenários da spec ficam no aceite (RF-013); aqui, acessibilidade,
// continuar e pular, atalhos, conclusão, erro ao salvar e quem não vê o assistente.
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

const DONE_MESSAGE =
  "Configuração inicial concluída. Acompanhe o que falta em Saúde da configuração.";

const wizard = (page: Page) => page.getByRole("region", { name: "Configuração inicial" });
const health = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Saúde da configuração" });
const button = (page: Page, name: string) =>
  wizard(page).getByRole("button", { name, exact: true });

async function expectStep(page: Page, position: number, label: string) {
  await expect(wizard(page).locator('[aria-current="step"]')).toContainText(label);
  await expect(wizard(page).getByRole("heading", { level: 2, name: label })).toBeVisible();
  await expect(wizard(page).getByText(`Etapa ${position} de 5`, { exact: true })).toBeVisible();
}

async function savedStep(world: World, tenant: TenantFixture): Promise<string | null> {
  const result = await world.call<{ onboardingStep?: string | null }>("GET", "/tenant", {
    token: tenant.people.admin!.token,
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body.onboardingStep ?? null;
}

async function setStep(world: World, tenant: TenantFixture, onboardingStep: string) {
  const result = await world.call("PATCH", "/tenant", {
    token: tenant.people.admin!.token,
    body: { onboardingStep },
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
}

test("acessibilidade: sem violações sérias no assistente (claro e escuro)", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  await world.signIn(page, tenant.people.admin!);

  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
    await page.goto("/");
    await expectStep(page, 1, "Dados da empresa");
    await expect(health(page)).toBeVisible();
    await expectNoSeriousViolations(page, `assistente (${scheme})`);
  }
});

test("continuar e pular avançam, a etapa fica gravada e a última conclui o assistente", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  await world.signIn(page, tenant.people.admin!);
  const link = (name: string) => wizard(page).getByRole("link", { name, exact: true });

  await page.goto("/");
  await expectStep(page, 1, "Dados da empresa");
  await expect(link("Abrir Perfil da empresa")).toHaveAttribute("href", "/perfil-da-empresa");
  await button(page, "Continuar").click();

  await expectStep(page, 2, "Integrações");
  await expect(wizard(page).getByText("Concluída: Dados da empresa")).toBeAttached();
  await expect(link("Abrir Integrações")).toHaveAttribute("href", "/integracoes");
  await button(page, "Pular etapa").click();

  await expectStep(page, 3, "Usuários");
  await expect(link("Abrir Usuários e papéis")).toHaveAttribute("href", "/usuarios");
  expect(await savedStep(world, tenant)).toBe("integrations");

  // Voltar ao console retoma na etapa gravada.
  await page.reload();
  await expectStep(page, 3, "Usuários");
  await button(page, "Continuar").click();

  await expectStep(page, 4, "Regras e documentos");
  await expect(link("Abrir Regras")).toHaveAttribute("href", "/regras");
  await expect(link("Abrir Base de conhecimento")).toHaveAttribute("href", "/base-de-conhecimento");
  await button(page, "Continuar").click();

  await expectStep(page, 5, "Primeiro projeto");
  await expect(link("Abrir Projetos")).toHaveAttribute("href", "/projetos");
  await expect(button(page, "Continuar")).toHaveCount(0);
  await button(page, "Concluir").click();

  await expect(page.getByRole("status").filter({ hasText: DONE_MESSAGE })).toBeVisible();
  await expect(wizard(page)).toHaveCount(0);
  await expect(health(page)).toBeVisible();
  expect(await savedStep(world, tenant)).toBe("done");

  await page.reload();
  await expect(health(page)).toBeVisible();
  await expect(wizard(page)).toHaveCount(0);
});

test("erro ao salvar a etapa: avisa e fica na mesma etapa", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  await world.signIn(page, tenant.people.admin!);

  await page.goto("/");
  await expectStep(page, 1, "Dados da empresa");
  // A server action é um POST na própria página: sem resposta, a etapa não é gravada.
  await page.route("**/*", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await button(page, "Continuar").click();

  await expect(
    wizard(page)
      .getByRole("alert")
      .filter({ hasText: "Não foi possível salvar a etapa. Tente de novo." }),
  ).toBeVisible();
  await expectStep(page, 1, "Dados da empresa");
  expect(await savedStep(world, tenant)).toBeNull();
});

test("quem não tem users.manage vê a Saúde sem o assistente", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  const lead = await world.addPerson(tenant, "lead", "tech_lead");
  await world.signIn(page, lead);

  await page.goto("/");
  await expect(health(page)).toBeVisible();
  await expect(wizard(page)).toHaveCount(0);
});

test("tenant com o onboarding concluído não vê o assistente", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  await setStep(world, tenant, "done");
  await world.signIn(page, tenant.people.admin!);

  await page.goto("/");
  await expect(health(page)).toBeVisible();
  await expect(wizard(page)).toHaveCount(0);
});
