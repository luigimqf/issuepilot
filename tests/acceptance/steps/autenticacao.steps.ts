// RF-002 — Autenticação no console. "vejo {string}" é usado também pelos cenários de RF-003.
import { expect } from "@playwright/test";
import { expectCliOutput } from "./cli.steps.js";
import { Given, Then, When } from "./fixtures.js";

Given("o tenant {string} com um usuário Tenant Admin", async ({ world }, name: string) => {
  world.meTenant = await world.createTenant(name);
});

Given(
  "que sou membro da organização WorkOS ligada a {string} como Tenant Admin",
  async ({ world }, name: string) => {
    world.meTenant = world.tenants[name]!;
    world.me = world.meTenant.people.admin!;
  },
);

When("faço login", async ({ world, page }) => {
  await world.signIn(page, world.me!);
  await page.goto("/");
});

Then("vejo a tela inicial de {string} com o menu do meu papel", async ({ page }, name: string) => {
  // Feature 008: para o Tenant Admin a tela Início é a Saúde da configuração; o nome do tenant fica no menu lateral.
  await expect(
    page.getByRole("heading", { level: 1, name: "Saúde da configuração" }),
  ).toBeVisible();
  await expect(page.getByRole("complementary").getByText(name, { exact: true })).toBeVisible();
  const menu = page.getByRole("navigation", { name: "Menu principal" });
  await expect(menu.getByRole("link", { name: "Início" })).toBeVisible();
  // Tenant Admin tem users.manage: o menu mostra Usuários e papéis.
  await expect(menu.getByRole("link", { name: "Usuários e papéis" })).toBeVisible();
});

Given("que me autentiquei no WorkOS sem pertencer a nenhum tenant", async ({ world }) => {
  world.me = world.person(`sem-tenant-${world.runId}@exemplo.test`, null);
});

When("acesso o console", async ({ world, page }) => {
  await world.signIn(page, world.me!);
  await page.goto("/");
});

Then("vejo {string}", async ({ world, page }, text: string) => {
  // Cenários de CLI (feature 007): o texto é o que o MCP server devolveu, não o da tela.
  if (typeof world.data.cliOutput === "string") return expectCliOutput(world, text);
  // O mesmo texto pode aparecer no alerta do topo e junto do campo (ex. mapeamento inválido).
  await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
});
