// Steps de RF-013 (onboarding guiado), feature 008. O assistente fica na tela Início.
import { expect, type Page } from "@playwright/test";
import { Given, Then, When, type World } from "./fixtures.js";

const STEP_BY_LABEL: Record<string, string> = {
  "Dados da empresa": "company",
  Integrações: "integrations",
  Usuários: "users",
  "Regras e documentos": "rules_and_documents",
  "Primeiro projeto": "first_project",
};

/** Assistente na tela Início: região nomeada, com a etapa atual marcada. */
const wizard = (page: Page) => page.getByRole("region", { name: "Configuração inicial" });

async function expectCurrentStep(page: Page, label: string) {
  await expect(wizard(page)).toBeVisible();
  await expect(wizard(page).locator('[aria-current="step"]')).toContainText(label);
  await expect(wizard(page).getByRole("heading", { level: 2, name: label })).toBeVisible();
}

async function enter(world: World, page: Page) {
  world.me = world.meTenant!.people.admin!;
  await world.signIn(page, world.me);
  await page.goto("/");
}

Given("um tenant recém-criado", async ({ world }) => {
  world.meTenant = await world.createTenant("Acme");
});

When("o Tenant Admin entra pela primeira vez", async ({ world, page }) => {
  await enter(world, page);
});

Then("vê o assistente na etapa {string}", async ({ page }, label: string) => {
  await expectCurrentStep(page, label);
});

Given("que concluí {string} e {string}", async ({ world }, first: string, second: string) => {
  const token = world.meTenant!.people.admin!.token;
  for (const label of [first, second]) {
    const result = await world.call("PATCH", "/tenant", {
      token,
      body: { onboardingStep: STEP_BY_LABEL[label] },
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
  }
});

When("volto ao console", async ({ world, page }) => {
  await enter(world, page);
});

Then("o assistente abre em {string}", async ({ page }, label: string) => {
  await expectCurrentStep(page, label);
});
