// RF-003 — Usuários, convites e papéis.
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { eventsRepo, identityRepo } from "@issue-pilot/db";
import { CliSession } from "../../support/mcp-client.js";
import { loggedInToken, run } from "./cli.steps.js";
import { Given, Then, When, type Person } from "./fixtures.js";
import {
  createTemplate,
  descriptionWith,
  intakeSetup,
  OPT_IN_LABEL,
  poCreates,
  waitState,
} from "./intake.shared.js";

const DAY = 24 * 60 * 60 * 1000;

Given(
  "o tenant {string} com um projeto {string}",
  async ({ world }, name: string, project: string) => {
    world.meTenant = await world.createTenant(name, { projects: [project] });
  },
);

Given("que sou Tenant Admin", async ({ world, page }) => {
  world.me = world.meTenant!.people.admin!;
  await world.signIn(page, world.me);
});

Given("que sou o único Tenant Admin", async ({ world, page }) => {
  world.me = world.meTenant!.people.admin!;
  await world.signIn(page, world.me);
});

Given("que sou Tech Lead", async ({ world, page }) => {
  world.me = await world.addPerson(world.meTenant!, "lead", "tech_lead");
  await world.signIn(page, world.me);
});

async function invite(page: Page, email: string, scope?: { role: string; project: string }) {
  await page.goto("/usuarios");
  await page.getByRole("button", { name: "Convidar pessoa" }).click();
  const dialog = page.getByRole("dialog", { name: "Convidar pessoa" });
  await dialog.getByLabel("E-mail corporativo").fill(email);
  if (scope) {
    await dialog.getByLabel("Papel").selectOption({ label: scope.role });
    await dialog.getByLabel("Projeto").selectOption({ label: scope.project });
  }
  await dialog.getByRole("button", { name: "Enviar convite" }).click();
}

When(
  "convido {string} como Developer no projeto {string}",
  async ({ world, page }, email: string, project: string) => {
    world.data.invitedEmail = email;
    await invite(page, email, { role: "Developer", project });
  },
);

When("convido {string}", async ({ page }, email: string) => {
  await invite(page, email);
});

When("convido {string} de novo", async ({ page }, email: string) => {
  await invite(page, email);
});

When("removo meu papel de Tenant Admin", async ({ world, page }) => {
  await page.goto("/usuarios");
  const myRow = page.getByRole("row", { name: new RegExp(world.me!.email) });
  await myRow.getByRole("button", { name: "Remover papel Tenant Admin" }).click();
});

async function saveSettings(page: Page, limit: number, approver?: string) {
  await page.goto("/usuarios");
  const section = page.getByRole("region", { name: "Configurações da pipeline" });
  await section
    .getByLabel("Tentativas automáticas de correção antes de escalar para o dev")
    .fill(String(limit));
  if (approver) await section.getByRole("radio", { name: approver }).check();
  await section.getByRole("button", { name: "Salvar" }).click();
}

When(
  "defino o limite de iterações como {int} e {string} para decidir mudanças de escopo",
  async ({ page }, limit: number, approver: string) => {
    await saveSettings(page, limit, approver);
  },
);

When("defino o limite de iterações como {int}", async ({ page }, limit: number) => {
  await saveSettings(page, limit);
});

Then(
  "ao aceitar, Ana tem a permissão {string} só em {string}",
  async ({ world }, permission: string, project: string) => {
    const tenant = world.meTenant!;
    const ana = world.person(world.data.invitedEmail as string, tenant.orgId, "Ana");
    const me = await world.call<{ permissions: unknown[] }>("GET", "/me", { token: ana.token });
    expect(me.status).toBe(200);
    expect(me.body.permissions).toEqual([{ permission, projectId: tenant.projects[project] }]);
  },
);

Then("um evento {string} é gravado", async ({ world }, eventType: string) => {
  const events = await world.db.withTenant(world.meTenant!.id, (tx) =>
    eventsRepo.listEventsByType(tx, eventType),
  );
  // Um passo anterior pode dizer de que evento se trata (ex. a regra criada no cenário); sem isso, basta haver um.
  const expected = world.data.expectedEvent as Record<string, unknown> | undefined;
  if (expected) expect(events).toContainEqual(expect.objectContaining(expected));
  else expect(events.length).toBeGreaterThan(0);
});

Given("um convite pendente para {string}", async ({ world }, email: string) => {
  const res = await world.call("POST", "/invitations", {
    token: world.meTenant!.people.admin!.token,
    body: { email, roles: [{ roleKey: "developer" }] },
  });
  expect(res.status).toBe(201);
});

When(/^chamo POST \/invitations$/, async ({ world }) => {
  await world.call("POST", "/invitations", {
    token: world.me!.token,
    body: { email: `novo-${world.runId}@exemplo.test`, roles: [{ roleKey: "developer" }] },
  });
});

Then("o menu {string} não aparece para mim", async ({ world, page }, item: string) => {
  await page.goto("/");
  // Feature 008: o ator do cenário é o Tech Lead, que tem `config_health.read`: a tela Início é a Saúde da
  // configuração, e o nome do tenant fica no menu lateral.
  await expect(
    page.getByRole("complementary").getByText(world.meTenant!.name, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 1, name: "Saúde da configuração" }),
  ).toBeVisible();
  const menu = page.getByRole("navigation", { name: "Menu principal" });
  await expect(menu.getByRole("link", { name: "Início" })).toBeVisible();
  await expect(menu.getByRole("link", { name: item })).toHaveCount(0);
});

Given("um convite enviado há {int} dias", async ({ world }, days: number) => {
  const tenant = world.meTenant!;
  const email = `expirado-${world.runId}@${tenant.slug}.test`;
  const createdAt = new Date(Date.now() - days * DAY);
  await world.db.withTenant(tenant.id, (tx) =>
    identityRepo.insertInvitation(tx, {
      id: randomUUID(),
      tenantId: tenant.id,
      email,
      roles: [{ roleKey: "developer" }],
      invitedBy: tenant.people.admin!.id!,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + 7 * DAY),
    }),
  );
  world.data.expiredEmail = email;
});

When("a pessoa tenta aceitá-lo", async ({ world, page }) => {
  const person = world.person(world.data.expiredEmail as string, world.meTenant!.orgId);
  await world.signIn(page, person);
  await page.goto("/");
});

Then("vê {string}", async ({ page }, text: string) => {
  await expect(page.getByText(text, { exact: true })).toBeVisible();
});

// Dependem dos tokens de CLI (feature 007) e do /issue-pilot:list (feature 010).
// ── Tokens de CLI (feature 007) ──
Given("Ana com dois tokens de CLI ativos", async ({ world }) => {
  const ana = await world.addPerson(world.meTenant!, "ana", "developer");
  const tokens = [
    await world.issueCliToken(ana, "notebook-ana"),
    await world.issueCliToken(ana, "desktop-ana"),
  ];
  world.data.ana = ana;
  world.data.cliTokens = tokens;
});

When("o Tenant Admin desativa Ana", async ({ world }) => {
  const ana = world.data.ana as Person;
  const res = await world.call("PATCH", `/users/${ana.id}`, {
    token: world.meTenant!.people.admin!.token,
    body: { status: "deactivated" },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
});

Then("os dois tokens são revogados e o próximo comando dela no CLI falha", async ({ world }) => {
  const ana = world.data.ana as Person;
  const tokens = world.data.cliTokens as Array<{ id: string; token: string }>;
  const listed = await world.call<{ data: unknown[] }>("GET", `/cli/tokens?userId=${ana.id}`, {
    token: world.meTenant!.people.admin!.token,
  });
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  expect(listed.body.data).toEqual([]);
  const events = await world.db.withTenant(world.meTenant!.id, (tx) =>
    eventsRepo.listEventsByType(tx, "cli_token.revoked"),
  );
  expect(events).toHaveLength(2);

  for (const { token } of tokens) {
    const cli = await CliSession.start({ token });
    world.cleanup.push(() => cli.close());
    const result = await cli.call("get_rules");
    expect(result.text).toContain("Sua sessão foi encerrada. Rode /issue-pilot:login.");
  }
});
// Feature 010: a tarefa entra na pipeline pelo webhook, sem responsável vinculado (o Jira não mostra o e-mail).
Given("que o Jira não expôs o e-mail de Ana", async ({ world }) => {
  const { tenant } = await intakeSetup(world);
  await createTemplate(world, "feature", ["Contexto"]);
  const account = { accountId: `acc-ana-${world.runId}`, displayName: "Ana", email: null };
  world.data.jiraAccountId = account.accountId;
  await poCreates(world, "PAG-60", {
    issueType: "Story",
    labels: [OPT_IN_LABEL],
    description: descriptionWith(["Contexto"]),
    assignee: account,
  });
  await waitState(world, "PAG-60", ["ready"]);
  expect((await world.issueByKey(tenant, "PAG-60"))!.assignee_user_id).toBeNull();
  await loggedInToken(world);
  expect(await run(world, "list_issues")).not.toContain("PAG-60");
});

When("o Tenant Admin informa a conta Jira de Ana", async ({ world }) => {
  const { tenant, dev } = await intakeSetup(world);
  const patched = await world.call("PATCH", `/users/${dev.id}`, {
    token: tenant.people.admin!.token,
    body: { issueTrackerAccountId: world.data.jiraAccountId as string },
  });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
});

Then(
  /^as tarefas atribuídas a essa conta passam a aparecer no \/issue-pilot:list de Ana$/,
  async ({ world }) => {
    expect(await run(world, "list_issues")).toContain("PAG-60");
  },
);
