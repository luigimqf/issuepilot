// T33 (feature 008) — tela Saúde da configuração em `/` (mockup aprovado em
// design/telas/saude-da-configuracao.html). O cenário da spec fica no aceite (RF-012); aqui, acessibilidade,
// seletor de projeto, Tech Lead restrito a um projeto e os papéis que continuam com a saudação.
import AxeBuilder from "@axe-core/playwright";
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

async function expectNoSeriousViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, `${label}: ${serious.map((v) => `${v.id}: ${v.help}`).join("; ")}`).toEqual([]);
}

const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Saúde da configuração" });
const group = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const check = (page: Page, key: string) => page.locator(`[data-health-check="${key}"]`);
const selector = (page: Page) => page.getByLabel("Projeto", { exact: true });

/** Tenant com o projeto Pagamentos: `acme/legacy` (sem CLAUDE.md) e sem template de spike. */
async function setupWithPending(world: World) {
  const tenant = await world.createTenant("Acme");
  const ids = await world.configureProject(tenant, {
    repository: "acme/legacy",
    templates: ["feature", "bug", "chore"],
  });
  return { tenant, ...ids };
}

test("acessibilidade: sem violações sérias na Saúde da configuração (claro e escuro)", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant, projectId } = await setupWithPending(world);
  await world.signIn(page, tenant.people.admin!);

  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);

    await page.goto("/");
    await expect(heading(page)).toBeVisible();
    await expect(check(page, "integrations.issue_tracker_connected")).toBeVisible();
    await expectNoSeriousViolations(page, `saúde, só a empresa (${scheme})`);

    await page.goto(`/?projeto=${projectId}`);
    await expect(check(page, "claude_md.present")).toBeVisible();
    await expectNoSeriousViolations(page, `saúde, projeto com pendências (${scheme})`);
  }
});

test("seletor de projeto: a empresa por padrão; o projeto traz o CLAUDE.md e o perfil por repositório", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant, projectId } = await setupWithPending(world);
  await world.signIn(page, tenant.people.admin!);

  await page.goto("/");
  await expect(heading(page)).toBeVisible();
  await expect(selector(page)).toHaveValue("");
  await expect(selector(page).locator("option")).toHaveText(["Só a empresa", "Pagamentos"]);
  await expect(group(page, "Integrações")).toBeVisible();
  await expect(group(page, "CLAUDE.md do projeto")).toHaveCount(0);
  // Sem projeto, só o template de spike falta (aviso).
  await expect(
    page.getByRole("status").filter({ hasText: "Nenhuma pendência bloqueante" }),
  ).toHaveText("Nenhuma pendência bloqueante. Há 1 aviso para revisar.");

  await selector(page).selectOption({ label: "Pagamentos" });
  await page.waitForURL(new RegExp(`projeto=${projectId}`));
  await expect(selector(page)).toHaveValue(projectId);

  const claudeMd = group(page, "CLAUDE.md do projeto");
  await expect(claudeMd.getByText("faltando", { exact: true })).toBeVisible();
  const present = check(page, "claude_md.present");
  await expect(present).toContainText("CLAUDE.md presente");
  await expect(present).toContainText("acme/legacy");
  await expect(present.getByText("Bloqueante", { exact: true })).toBeVisible();
  await expect(
    present.getByText("O repositório acme/legacy não tem CLAUDE.md na raiz do branch padrão."),
  ).toBeVisible();
  await expect(present.getByRole("link", { name: /^Resolver/ })).toHaveAttribute(
    "href",
    /^\/projetos/,
  );
  // Item ok: só o título, sem mensagem nem "Resolver".
  const jira = check(page, "integrations.issue_tracker_connected");
  await expect(jira).toContainText("Jira conectado");
  await expect(jira.getByRole("link")).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "Enquanto houver pendência bloqueante" }),
  ).toContainText("a pipeline não roda neste projeto.");

  await selector(page).selectOption({ label: "Só a empresa" });
  await page.waitForURL((url) => !url.searchParams.has("projeto"));
  await expect(group(page, "CLAUDE.md do projeto")).toHaveCount(0);
});

test("projeto sem repositório: explica o que falta vincular", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme", { projects: ["CRM"] });
  await world.signIn(page, tenant.people.admin!);

  await page.goto(`/?projeto=${tenant.projects.CRM}`);
  await expect(heading(page)).toBeVisible();
  await expect(
    page.getByText(
      "Este projeto ainda não tem repositório vinculado. Vincule um repositório em Projetos para ver o CLAUDE.md e o perfil dele aqui.",
    ),
  ).toBeVisible();
});

test("Tech Lead restrito a um projeto só escolhe o projeto dele", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme", { projects: ["Pagamentos", "CRM"] });
  const lead = await world.addPerson(tenant, "lead", "tech_lead", "Pagamentos");
  await world.signIn(page, lead);

  await page.goto("/");
  await expect(heading(page)).toBeVisible();
  await expect(selector(page).locator("option")).toHaveText(["Só a empresa", "Pagamentos"]);

  // Projeto que ele não enxerga na query: fica na empresa, sem erro.
  await page.goto(`/?projeto=${tenant.projects.CRM}`);
  await expect(heading(page)).toBeVisible();
  await expect(selector(page)).toHaveValue("");
});

test("PO e Developer continuam com a saudação, sem a Saúde nem o assistente", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme", { projects: ["Pagamentos"] });
  const po = await world.addPerson(tenant, "po", "po");
  const dev = await world.addPerson(tenant, "dev", "developer", "Pagamentos");

  for (const person of [po, dev]) {
    await page.context().clearCookies();
    await world.signIn(page, person);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Acme" })).toBeVisible();
    await expect(page.getByText(/^Olá, /)).toBeVisible();
    await expect(heading(page)).toHaveCount(0);
    await expect(page.locator("[data-health-check]")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Configuração inicial" })).toHaveCount(0);
  }
});

test("feature 009: status mapeado apagado no Jira aparece como aviso, com o link do mapeamento", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  const { projectId } = await world.configureProject(tenant, { repository: "acme/payments" });
  const item = check(page, "integrations.status_sync");
  await world.signIn(page, tenant.people.admin!);

  // Sem falha de sincronização, o item está ok e mostra o título.
  await page.goto(`/?projeto=${projectId}`);
  await expect(heading(page)).toBeVisible();
  await expect(item).toContainText("Status do Jira em dia");

  // Uma tarefa cuja sincronização falhou porque o status mapeado não existe mais no Jira.
  await world.setProjectStatusMapping(tenant, projectId, "spec_approved", {
    statusId: "99999",
    statusName: "Aprovado antigo",
    labels: ["ip:spec-approved"],
  });
  await world.seedIssue(tenant, projectId, "PAG-42", "spec_approved", {
    sync: { status: "failed", error: "status_not_found" },
  });
  await page.reload();
  await expect(item).toContainText(
    'Mapeamento de status desatualizado: o status "Aprovado antigo" não existe mais no Jira.',
  );
  await expect(item).toContainText("Atualize o mapeamento em Mapeamento de status.");
  await expect(group(page, "Integrações")).toContainText("Mapeamento de status desatualizado");
  await expect(item.getByRole("link")).toHaveAttribute("href", /\/mapeamento-de-status$/);
  await page.mouse.move(0, 0);
  await expectNoSeriousViolations(page, "item de status desatualizado");
});
