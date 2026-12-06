// Steps de RF-007 (perfil da empresa e perfil do projeto), feature 004.
import { expect, type Locator, type Page } from "@playwright/test";
import { Given, Then, When, type World } from "./fixtures.js";

async function openCompanyProfile(page: Page) {
  await page.goto("/perfil-da-empresa");
  await expect(page.getByRole("heading", { level: 1, name: "Perfil da empresa" })).toBeVisible();
}

Given("que sou Tech Lead no projeto {string}", async ({ world, page }, project: string) => {
  const tenant = world.meTenant!;
  const created = await world.call<{ id: string }>("POST", "/projects", {
    token: tenant.people.admin!.token,
    body: { name: project },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  tenant.projects[project] = created.body.id;
  world.me = await world.addPerson(tenant, "lead", "tech_lead", project);
  world.data.project = project;
  await world.signIn(page, world.me);
});

When(
  "adiciono o termo {string} ao glossário e o critério de DoD {string}",
  async ({ page }, term: string, criterion: string) => {
    await openCompanyProfile(page);
    const glossary = page.getByRole("group", { name: "Glossário de domínio" });
    await glossary.getByRole("button", { name: "Adicionar termo" }).click();
    await glossary.getByLabel("Termo", { exact: true }).last().fill(term);
    await glossary.getByLabel("Definição", { exact: true }).last().fill(`Definição de ${term}`);
    const done = page.getByRole("group", { name: "Definition of Done" });
    await done.getByRole("button", { name: "Adicionar critério" }).click();
    await done.getByLabel("Critério", { exact: true }).last().fill(criterion);
    await page.getByRole("button", { name: "Salvar perfil" }).click();
  },
);

When(/^chamo PUT \/company-profile$/, async ({ world }) => {
  await world.call("PUT", "/company-profile", {
    token: world.me!.token,
    body: { companyDescription: `Empresa ${world.runId}` },
  });
});

async function openProjectProfileEditor(world: World, page: Page) {
  const project = world.data.project as string;
  await page.goto("/projetos");
  const region = page.getByRole("region", { name: project, exact: true });
  await region.getByRole("button", { name: "Perfil do projeto", exact: true }).click();
  await region.getByRole("button", { name: "Editar perfil" }).click();
  return page.getByRole("dialog", { name: "Perfil do projeto" });
}

When(
  "informo stack {string}, teste {string}, lint {string}, build {string}",
  async ({ world, page }, stack: string, test: string, lint: string, build: string) => {
    const dialog = await openProjectProfileEditor(world, page);
    await dialog.getByLabel("Stack", { exact: true }).fill(stack);
    await dialog.getByLabel("Comando de teste", { exact: true }).fill(test);
    await dialog.getByLabel("Comando de lint", { exact: true }).fill(lint);
    await dialog.getByLabel("Comando de build", { exact: true }).fill(build);
    await dialog.getByRole("button", { name: "Salvar perfil" }).click();
  },
);

// ── Perfil do repositório (adendo de 2026-12-06) ──
async function openProfileSection(world: World, page: Page) {
  const project = world.data.project as string;
  await page.goto("/projetos");
  const region = page.getByRole("region", { name: project, exact: true });
  await region.getByRole("button", { name: "Perfil do projeto", exact: true }).click();
  return region;
}

const repositoryItem = (scope: Locator, fullName: string) =>
  scope.getByRole("listitem").filter({ hasText: fullName });

When(
  "personalizo o perfil de {string} com stack {string} e teste {string}",
  async ({ world, page }, fullName: string, stack: string, test: string) => {
    const region = await openProfileSection(world, page);
    await repositoryItem(region, fullName)
      .getByRole("button", { name: `Personalizar perfil de ${fullName}` })
      .click();
    const dialog = page.getByRole("dialog", { name: "Perfil do repositório" });
    await dialog.getByLabel("Stack", { exact: true }).fill(stack);
    await dialog.getByLabel("Comando de teste", { exact: true }).fill(test);
    await dialog.getByRole("button", { name: "Salvar perfil" }).click();
    // O diálogo fecha quando a API confirma (senão a navegação seguinte cortaria a ação).
    await expect(dialog).toBeHidden();
  },
);

Then(
  "{string} aparece com perfil próprio e {string} com o perfil do projeto",
  async ({ world, page }, own: string, inherited: string) => {
    const project = world.data.project as string;
    const region = page.getByRole("region", { name: project, exact: true });
    await expect(repositoryItem(region, own).getByText("Perfil próprio")).toBeVisible();
    await expect(
      repositoryItem(region, inherited).getByText("Usa o perfil do projeto"),
    ).toBeVisible();

    const listed = await world.call<{ data: Array<{ id: string; fullName: string }> }>(
      "GET",
      `/projects/${world.meTenant!.projects[project]}/repositories`,
      { token: world.me!.token },
    );
    const sourceOf = async (fullName: string) => {
      const repo = listed.body.data.find((r) => r.fullName === fullName)!;
      const profile = await world.call<{ source: string }>(
        "GET",
        `/repositories/${repo.id}/profile`,
        {
          token: world.me!.token,
        },
      );
      return profile.body.source;
    };
    expect(await sourceOf(own)).toBe("repository");
    expect(await sourceOf(inherited)).toBe("project");
  },
);
