// Steps de RF-029 (contas vinculadas) e RF-030 (primeiros passos), feature 016. O login na Atlassian é o do
// adapter fake: a URL de autorização aponta direto para a volta da API, e o `code` escolhe a conta.
import { expect, type Page } from "@playwright/test";
import { identityRepo } from "@issue-pilot/db";
import { fakeLinkAccountName } from "@issue-pilot/integrations";
import { apiUrl, appUrl } from "../../e2e/urls.js";
import { loggedInToken, run } from "./cli.steps.js";
import { Given, Then, When, type Person, type World } from "./fixtures.js";
import {
  createTemplate,
  descriptionWith,
  intakeSetup,
  OPT_IN_LABEL,
  poCreates,
  poEdits,
  waitDelivery,
  waitState,
} from "./intake.shared.js";
import { rewriteCallback } from "./integracoes.steps.js";

const SECTIONS = ["Contexto"];

/** Id da conta no Jira, único por execução (o banco de teste guarda as anteriores). */
const accountId = (world: World, label: string) => `${label}-${world.runId}`;
const linkCode = (account: string) => `fake-link-ok.${account}`;
const myAccount = (world: World) => accountId(world, "acc-eu");

const accounts = (page: Page) => page.getByRole("region", { name: "Contas vinculadas" });

async function openAccount(page: Page) {
  await page.goto("/minha-conta");
  await expect(page.getByRole("heading", { level: 1, name: "Minha conta" })).toBeVisible();
}

/** Inicia o vínculo na tela e espera a volta da Atlassian (fake). */
async function linkInBrowser(page: Page, button: string, query: Record<string, string | null>) {
  await openAccount(page);
  await rewriteCallback(page, "jira", query);
  const back = page.waitForRequest((request) =>
    request.url().startsWith(`${apiUrl}/integrations/jira/oauth/callback`),
  );
  await accounts(page).getByRole("button", { name: button, exact: true }).click();
  await back;
  await page.waitForURL(/\/minha-conta/);
  await expect(page.getByRole("heading", { level: 1, name: "Minha conta" })).toBeVisible();
}

async function linkViaApi(world: World, person: Person, account: string) {
  expect(await world.linkJiraAccount(person, linkCode(account))).toBe("vinculada");
  expect(await world.trackerAccountOf(world.meTenant!, person.id!)).toBe(account);
}

async function unlinkViaApi(world: World, person: Person) {
  const res = await world.call("DELETE", "/me/linked-accounts/jira", { token: person.token });
  expect(res.status, JSON.stringify(res.body)).toBe(204);
  expect(await world.trackerAccountOf(world.meTenant!, person.id!)).toBeNull();
}

/** Tarefa do Jira atribuída à minha conta, sem o e-mail (o vínculo por e-mail não acontece). */
async function assignedIssue(world: World, key: string) {
  await intakeSetup(world);
  await createTemplate(world, "feature", SECTIONS);
  await poCreates(world, key, {
    issueType: "Story",
    labels: [OPT_IN_LABEL],
    description: descriptionWith(SECTIONS),
    assignee: { accountId: myAccount(world), displayName: "Eu", email: null },
  });
  await waitState(world, key, ["ready"]);
}

const notice = `Sua conta do Jira ainda não está vinculada. Vincule em ${appUrl}/minha-conta.`;

async function listInCli(world: World): Promise<string> {
  if (!world.data.cliToken) await loggedInToken(world);
  const output = await run(world, "list_issues");
  // "vejo {string}" volta a conferir a tela nos passos seguintes.
  delete world.data.cliOutput;
  return output;
}

// ── Preparação ──

Given("o Jira da empresa está conectado", async ({ world }) => {
  await world.connectJira(world.meTenant!);
});

Given(
  "o Jira da empresa está conectado, com a tarefa {string} atribuída à minha conta",
  async ({ world }, key: string) => {
    await assignedIssue(world, key);
    const row = await world.issueByKey(world.meTenant!, key);
    expect(row!.assignee_user_id).toBeNull();
  },
);

Given(
  "outro usuário do tenant já vinculou a conta {string}",
  async ({ world }, account: string) => {
    const bia = await world.addPerson(world.meTenant!, "bia", "developer");
    await linkViaApi(world, bia, accountId(world, account));
  },
);

Given("que tenho a conta {string} vinculada", async ({ world }, account: string) => {
  await linkViaApi(world, world.me!, accountId(world, account));
});

Given(
  "que tenho essa conta vinculada e sou responsável por {string}",
  async ({ world }, key: string) => {
    await linkViaApi(world, world.me!, myAccount(world));
    expect(await listInCli(world)).toContain(key);
    expect((await world.issueByKey(world.meTenant!, key))!.assignee_user_id).toBe(world.me!.id);
  },
);

Given("que desvinculei a minha conta e o Jira expõe o meu e-mail", async ({ world }) => {
  await linkViaApi(world, world.me!, myAccount(world));
  await unlinkViaApi(world, world.me!);
});

Given("Ana com a conta do Jira vinculada e Bia sem vínculo", async ({ world }) => {
  const ana = await world.addPerson(world.meTenant!, "ana", "developer");
  await world.addPerson(world.meTenant!, "bia", "developer");
  world.data.ana = ana;
  await linkViaApi(world, ana, accountId(world, "acc-ana"));
});

Given("o onboarding do tenant terminou", async ({ world }) => {
  const res = await world.call("PATCH", "/tenant", {
    token: world.meTenant!.people.admin!.token,
    body: { onboardingStep: "done" },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
});

Given("que sou Tech Lead e PO", async ({ world, page }) => {
  const tenant = world.meTenant!;
  world.me = await world.addPerson(tenant, "lead", "tech_lead");
  const res = await world.call("POST", `/users/${world.me.id}/role-assignments`, {
    token: tenant.people.admin!.token,
    body: { roleKey: "po", projectId: null },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await world.signIn(page, world.me);
});

// ── Vincular ──

When(
  "abro {string}, clico em {string} e autorizo na Atlassian",
  async ({ world, page }, screen: string, button: string) => {
    expect(screen).toBe("Minha conta");
    await linkInBrowser(page, button, { code: linkCode(myAccount(world)) });
  },
);

When("autorizo na Atlassian com uma conta que não existe no site da empresa", async ({ page }) => {
  await linkInBrowser(page, "Vincular conta do Jira", { code: "fake-link-other-site" });
});

When("autorizo na Atlassian com a conta {string}", async ({ world, page }, account: string) => {
  await linkInBrowser(page, "Vincular conta do Jira", {
    code: linkCode(accountId(world, account)),
  });
});

When("cancelo a autorização na Atlassian", async ({ page }) => {
  await linkInBrowser(page, "Vincular conta do Jira", { code: null, error: "access_denied" });
});

When("abro a tela Minha conta", async ({ page }) => {
  await openAccount(page);
});

When(
  "clico em {string} na tela Minha conta e autorizo com a conta {string}",
  async ({ world, page }, button: string, account: string) => {
    world.data.newAccount = accountId(world, account);
    await linkInBrowser(page, button, { code: linkCode(accountId(world, account)) });
  },
);

When("clico em {string} na tela Minha conta e confirmo", async ({ page }, button: string) => {
  await openAccount(page);
  await accounts(page).getByRole("button", { name: button, exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Desvincular a conta do Jira?" });
  await dialog.getByRole("button", { name: button, exact: true }).click();
  await expect(dialog).toBeHidden();
});

When(
  "chego à volta da autorização sem o estado emitido para a minha sessão",
  async ({ world, page }) => {
    // O state é de verdade, mas foi emitido para outro navegador: falta o cookie que o liga a este.
    const started = await world.call<{ authorizeUrl: string }>(
      "POST",
      "/me/linked-accounts/jira/link",
      { token: world.me!.token },
    );
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const url = new URL(started.body.authorizeUrl);
    url.searchParams.set("code", linkCode(myAccount(world)));
    await page.goto(url.toString());
    await expect(page.getByRole("heading", { level: 1, name: "Minha conta" })).toBeVisible();
  },
);

Then("vejo {string} e o nome da conta", async ({ world, page }, text: string) => {
  await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
  await expect(accounts(page)).toContainText(
    `Vinculada a ${fakeLinkAccountName(myAccount(world))}`,
  );
});

Then("em {string} vejo {string}", async ({ page }, screen: string, text: string) => {
  expect(screen).toBe("Minha conta");
  await expect(page).toHaveURL(/\/minha-conta/);
  await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
});

Then("continuo sem conta do Jira vinculada", async ({ world }) => {
  expect(await world.trackerAccountOf(world.meTenant!, world.me!.id!)).toBeNull();
});

Then("o botão {string} está desativado", async ({ page }, button: string) => {
  await expect(accounts(page).getByRole("button", { name: button, exact: true })).toBeDisabled();
});

Then("a conta {string} substitui a anterior", async ({ world, page }, account: string) => {
  const expected = accountId(world, account);
  expect(await world.trackerAccountOf(world.meTenant!, world.me!.id!)).toBe(expected);
  await expect(accounts(page)).toContainText(`Vinculada a ${fakeLinkAccountName(expected)}`);
});

// ── CLI ──

Then(/^a tarefa "([^"]*)" aparece no meu \/issue-pilot:list$/, async ({ world }, key: string) => {
  const output = await listInCli(world);
  expect(output).toContain(key);
  expect(output).not.toContain("ainda não está vinculada");
});

Then(/^o meu \/issue-pilot:list avisa que falta o vínculo$/, async ({ world }) => {
  expect(await listInCli(world)).toContain(notice);
});

When(/^rodo "\/issue-pilot:list" logado no CLI e sem conta vinculada$/, async ({ world }) => {
  world.data.listOutput = await listInCli(world);
});

Then("o CLI mostra {string}", async ({ world }, text: string) => {
  expect(world.data.listOutput).toContain(text.replace("{APP_URL}", appUrl));
});

// ── Responsável e vínculo automático ──

When(
  "desvinculo a conta e {string} é lida de novo no Jira, com o mesmo responsável",
  async ({ world }, key: string) => {
    await unlinkViaApi(world, world.me!);
    await poEdits(world, key, { description: `${descriptionWith(SECTIONS)}\n\nMais detalhes.` }, [
      "description",
    ]);
    await waitDelivery(world, "processed");
  },
);

Then("continuo responsável por {string}", async ({ world }, key: string) => {
  expect((await world.issueByKey(world.meTenant!, key))!.assignee_user_id).toBe(world.me!.id);
});

Then(
  /^o meu \/issue-pilot:list não importa tarefas do Jira, mostra "([^"]*)" e avisa que falta o vínculo$/,
  async ({ world }, key: string) => {
    // Tarefa que só existe no Jira: se a importação rodasse, ela apareceria na lista.
    world.jiraIssue(world.meTenant!, "PAG-43", {
      issueType: "Story",
      labels: [OPT_IN_LABEL],
      description: descriptionWith(SECTIONS),
      assignee: { accountId: myAccount(world), displayName: "Eu", email: null },
    });
    const output = await listInCli(world);
    expect(output).toContain(key);
    expect(output).not.toContain("PAG-43");
    expect(output).toContain(notice);
  },
);

When("uma tarefa atribuída a mim entra na pipeline", async ({ world }) => {
  await intakeSetup(world);
  await createTemplate(world, "feature", SECTIONS);
  await poCreates(world, "PAG-44", {
    issueType: "Story",
    labels: [OPT_IN_LABEL],
    description: descriptionWith(SECTIONS),
    assignee: { accountId: myAccount(world), displayName: "Eu", email: world.me!.email },
  });
  await waitState(world, "PAG-44", ["ready"]);
});

Then("posso vincular de novo em {string}", async ({ world, page }, screen: string) => {
  expect(screen).toBe("Minha conta");
  await linkInBrowser(page, "Vincular conta do Jira", { code: linkCode(myAccount(world)) });
  expect(await world.trackerAccountOf(world.meTenant!, world.me!.id!)).toBe(myAccount(world));
});

// ── Usuários e papéis ──

When("abro a tela Usuários e papéis", async ({ page }) => {
  await page.goto("/usuarios");
  await expect(page.getByRole("heading", { level: 1, name: "Usuários e papéis" })).toBeVisible();
});

Then(
  "vejo se cada uma tem a conta do Jira vinculada, sem poder editá-la",
  async ({ world, page }) => {
    const people = world.meTenant!.people;
    const row = (person: Person) => page.getByRole("row", { name: new RegExp(person.email) });
    await expect(row(people.ana!).getByText("Vinculada", { exact: true })).toBeVisible();
    await expect(row(people.bia!).getByText("Não vinculada", { exact: true })).toBeVisible();
    await expect(page.getByText(accountId(world, "acc-ana"))).toHaveCount(0);
    await row(people.bia!)
      .getByRole("button", { name: `Mais ações para ${people.bia!.name}` })
      .click();
    await expect(page.getByRole("menuitem", { name: "Desativar" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /Jira/ })).toHaveCount(0);
  },
);

Then("um PATCH de usuário com a conta do Jira é recusado com 400", async ({ world }) => {
  const { admin, bia } = world.meTenant!.people;
  for (const body of [
    { issueTrackerAccountId: "acc-x" },
    { status: "active", issueTrackerAccountId: "acc-x" },
  ]) {
    const res = await world.call("PATCH", `/users/${bia!.id}`, { token: admin!.token, body });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
  }
  expect(await world.trackerAccountOf(world.meTenant!, bia!.id!)).toBeNull();
});

Then("a conta deixa de estar vinculada a Ana e Bia pode vinculá-la", async ({ world }) => {
  const { ana, bia } = world.meTenant!.people;
  expect(await world.trackerAccountOf(world.meTenant!, ana!.id!)).toBeNull();
  const user = await world.db.withTenant(world.meTenant!.id, (tx) =>
    identityRepo.findUserById(tx, ana!.id!),
  );
  expect(user!.status).toBe("deactivated");
  await linkViaApi(world, bia!, accountId(world, "acc-ana"));
});

// ── Primeiros passos ──

const firstSteps = (page: Page) => page.getByRole("region", { name: "Primeiros passos" });

When("abro o Início", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Início" }).first()).toBeVisible();
});

Then("vejo os primeiros passos:", async ({ page }, table: { raw(): string[][] }) => {
  await expect(firstSteps(page)).toBeVisible();
  const items = await firstSteps(page).getByRole("listitem").all();
  const titles = await Promise.all(items.map((item) => item.getAttribute("data-step-label")));
  expect(titles).toEqual(table.raw().map(([label]) => label));
});

const step = (page: Page, label: string) =>
  firstSteps(page).getByRole("listitem").filter({ hasText: label });

Then("o passo {string} aparece como feito", async ({ page }, label: string) => {
  await expect(step(page, label).getByText("Feito", { exact: true })).toBeVisible();
});

Then("o passo {string} aparece como pendente", async ({ page }, label: string) => {
  await expect(step(page, label).getByText("Pendente", { exact: true })).toBeVisible();
});

When("dispenso os primeiros passos", async ({ page }) => {
  await firstSteps(page).getByRole("button", { name: "Dispensar" }).click();
  await expect(firstSteps(page)).toBeHidden();
});

Then("a lista não aparece mais para mim", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Início" }).first()).toBeVisible();
  await expect(firstSteps(page)).toHaveCount(0);
});

Then("vejo o assistente de onboarding, e não os primeiros passos", async ({ page }) => {
  await expect(page.getByRole("region", { name: "Configuração inicial" })).toBeVisible();
  await expect(firstSteps(page)).toHaveCount(0);
});
