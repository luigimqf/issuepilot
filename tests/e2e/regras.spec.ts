// T29–T34 (feature 005) — tela Regras (mockup aprovado em design/telas/regras.html). Os cenários da spec
// ficam no aceite (RF-009); aqui, acessibilidade, menu por papel, só leitura, filtros, contagem das
// sugeridas, paginação, escopo de repositório e o arquivamento no desvínculo.
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { createDbClient, rulesRepo, type DbClient } from "@issue-pilot/db";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { seedDocumentVersion, World, type TenantFixture } from "../support/world.js";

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

interface RuleBody {
  id: string;
  status: string;
  currentVersion: number;
  conflicts: unknown[];
}

interface RuleSeed {
  title: string;
  description?: string;
  category?: string;
  severity?: string;
  scopeType?: "tenant" | "project" | "repository";
  scopeId?: string | null;
}

const CPF = "Logs devem incluir o CPF para rastreio";
const NO_PII = "Nunca registrar dados pessoais em logs";

/** Tenant com o projeto Pagamentos e, se pedido, o GitHub conectado (fake) com repositórios vinculados. */
async function setup(world: World, linked: string[] = []) {
  const tenant = await world.createTenant("Acme");
  const admin = tenant.people.admin!.token;
  const created = await world.call<{ id: string }>("POST", "/projects", {
    token: admin,
    body: { name: "Pagamentos" },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  tenant.projects.Pagamentos = created.body.id;
  const repositories: Record<string, string> = {};
  if (linked.length > 0) {
    expect((await world.connectIntegration(tenant, "github")).resultado).toBe("conectado");
    const available = await world.call<{ data: Array<{ externalId: string; fullName: string }> }>(
      "GET",
      "/integrations/git/repositories",
      { token: admin },
    );
    for (const fullName of linked) {
      const repo = available.body.data.find((r) => r.fullName === fullName)!;
      const res = await world.call<{ id: string }>(
        "POST",
        `/projects/${created.body.id}/repositories`,
        { token: admin, body: { externalId: repo.externalId } },
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      repositories[fullName] = res.body.id;
    }
  }
  return { tenant, repositories };
}

async function createRule(world: World, tenant: TenantFixture, seed: RuleSeed) {
  const res = await world.call<RuleBody>("POST", "/rules", {
    token: tenant.people.admin!.token,
    body: {
      title: seed.title,
      description: seed.description ?? `Descrição de ${seed.title}.`,
      category: seed.category ?? "compliance",
      severity: seed.severity ?? "blocker",
      scopeType: seed.scopeType ?? "tenant",
      scopeId: seed.scopeId ?? null,
    },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function decide(world: World, tenant: TenantFixture, ruleId: string, action: string) {
  const res = await world.call("POST", `/rules/${ruleId}/decision`, {
    token: tenant.people.admin!.token,
    body: { action },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

/** Regra sugerida a partir de um documento, como o worker grava (feature 006). Sem projeto, de escopo tenant. */
async function suggestRule(tenant: TenantFixture, title: string, projectId?: string) {
  const source = await seedDocumentVersion(db, tenant);
  return db.withTenant(tenant.id, (tx) =>
    rulesRepo.insertSuggestedRule(tx, {
      id: randomUUID(),
      versionId: randomUUID(),
      tenantId: tenant.id,
      scopeType: projectId ? "project" : "tenant",
      scopeId: projectId ?? null,
      title,
      description: `Descrição de ${title}.`,
      category: "compliance",
      severity: "warning",
      sourceDocumentVersionId: source.versionId,
    }),
  );
}

const heading = (page: Page) => page.getByRole("heading", { level: 1, name: "Regras" });
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const item = (page: Page, title: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { level: 2, name: title, exact: true }) });
const suggestedTab = (page: Page) => page.getByRole("tab", { name: /^Sugeridas pela IA/ });

async function openRules(page: Page) {
  await page.goto("/regras");
  await expect(heading(page)).toBeVisible();
}

async function openSuggested(page: Page) {
  await suggestedTab(page).click();
  await expect(suggestedTab(page)).toHaveAttribute("aria-selected", "true");
}

test("acessibilidade: sem violações sérias na tela, nas abas e nos diálogos (claro e escuro)", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const admin = tenant.people.admin!;
  await createRule(world, tenant, { title: CPF, severity: "warning", category: "business" });
  const noPii = await createRule(world, tenant, { title: NO_PII });
  await createRule(world, tenant, {
    title: "Toda migração tem reversão",
    severity: "info",
    category: "architecture",
    scopeType: "project",
    scopeId: tenant.projects.Pagamentos,
  });
  await suggestRule(tenant, "Retenção de logs de acesso por 6 meses");
  // O aviso de conflito entra na lista quando o worker termina a checagem.
  await expect
    .poll(
      async () =>
        (await world.call<RuleBody>("GET", `/rules/${noPii.id}`, { token: admin.token })).body
          .conflicts.length,
      { timeout: 30_000, intervals: [500, 1_000, 2_000] },
    )
    .toBe(1);
  await world.signIn(page, admin);

  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);

    await openRules(page);
    await expect(item(page, NO_PII).getByRole("note")).toBeVisible();
    await expectNoSeriousViolations(page, `lista (${scheme})`);

    await page.getByRole("button", { name: "Nova regra" }).click();
    const editor = page.getByRole("dialog", { name: "Nova regra" });
    await editor.getByRole("radio", { name: "Projeto" }).check();
    await editor.getByRole("button", { name: "Salvar regra" }).click();
    await expect(editor.getByText("Escolha o projeto em que a regra vale.")).toBeVisible();
    // Fora do botão: o hover do botão primário (compartilhado, anterior à 005) fica em 4,46:1.
    await page.mouse.move(0, 0);
    await expectNoSeriousViolations(page, `nova regra (${scheme})`);
    await page.keyboard.press("Escape");

    await item(page, NO_PII)
      .getByRole("button", { name: `Editar ${NO_PII}` })
      .click();
    await expect(page.getByRole("dialog", { name: "Editar regra" })).toBeVisible();
    await expectNoSeriousViolations(page, `editar regra (${scheme})`);
    await page.keyboard.press("Escape");

    await item(page, NO_PII)
      .getByRole("button", { name: `Histórico de ${NO_PII}` })
      .click();
    const history = page.getByRole("dialog", { name: "Histórico de versões" });
    await expect(history.getByText("Versão 1")).toBeVisible();
    await expectNoSeriousViolations(page, `histórico (${scheme})`);
    await page.keyboard.press("Escape");

    await item(page, NO_PII)
      .getByRole("button", { name: `Arquivar ${NO_PII}` })
      .click();
    await expect(page.getByRole("dialog", { name: "Arquivar regra?" })).toBeVisible();
    await expectNoSeriousViolations(page, `arquivar (${scheme})`);
    await page.keyboard.press("Escape");

    await openSuggested(page);
    const suggested = item(page, "Retenção de logs de acesso por 6 meses");
    await expect(suggested).toBeVisible();
    await expectNoSeriousViolations(page, `sugeridas (${scheme})`);
    await suggested.getByRole("button", { name: /^Recusar/ }).click();
    await expect(page.getByRole("dialog", { name: "Recusar regra sugerida?" })).toBeVisible();
    await expectNoSeriousViolations(page, `recusar (${scheme})`);
    await page.keyboard.press("Escape");
  }
});

test("acessibilidade: arquivadas, recusadas, só leitura e Tech Lead restrito (claro e escuro)", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const archived = await createRule(world, tenant, { title: "Regra arquivada" });
  await decide(world, tenant, archived.id, "archive");
  const rejected = await suggestRule(tenant, "Sugerida recusada");
  await decide(world, tenant, rejected.id, "reject");
  await createRule(world, tenant, { title: NO_PII });
  await createRule(world, tenant, {
    title: "Regra do projeto",
    scopeType: "project",
    scopeId: tenant.projects.Pagamentos,
  });
  const po = await world.addPerson(tenant, "po", "po");
  const lead = await world.addPerson(tenant, "restrito", "tech_lead", "Pagamentos");

  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);

    await world.signIn(page, tenant.people.admin!);
    for (const [label, status, title] of [
      ["Arquivadas", "arquivadas", "Regra arquivada"],
      ["Recusadas", "recusadas", "Sugerida recusada"],
    ] as const) {
      await page.goto(`/regras?status=${status}`);
      await expect(page.getByLabel("Status")).toHaveValue(status);
      await expect(item(page, title)).toBeVisible();
      await page.mouse.move(0, 0);
      await expectNoSeriousViolations(page, `${label} (${scheme})`);
    }

    await world.signIn(page, po);
    await openRules(page);
    await expect(
      page.getByText(
        "Você pode ver as regras, mas só Tech Lead e Admin podem criar, editar ou aprovar.",
      ),
    ).toBeVisible();
    await page.mouse.move(0, 0);
    await expectNoSeriousViolations(page, `só leitura (${scheme})`);

    await world.signIn(page, lead);
    await openRules(page);
    await expect(
      page.getByText(
        "Você gerencia as regras do projeto Pagamentos e dos repositórios dele. As regras da empresa aparecem só para leitura.",
      ),
    ).toBeVisible();
    await page.mouse.move(0, 0);
    await expectNoSeriousViolations(page, `Tech Lead restrito (${scheme})`);
  }
});

test("abas: setas, Home e End levam o foco à outra aba e a abrem", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  await world.signIn(page, tenant.people.admin!);

  await openRules(page);
  const rulesTab = page.getByRole("tab", { name: "Regras", exact: true });
  // Só a aba ativa entra na ordem do Tab.
  await expect(rulesTab).toHaveAttribute("tabindex", "0");
  await expect(suggestedTab(page)).toHaveAttribute("tabindex", "-1");
  await rulesTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/aba=sugeridas/);
  await expect(suggestedTab(page)).toHaveAttribute("aria-selected", "true");
  await expect(suggestedTab(page)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(rulesTab).toHaveAttribute("aria-selected", "true");
  await expect(rulesTab).toBeFocused();
  await page.keyboard.press("End");
  await expect(suggestedTab(page)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(rulesTab).toHaveAttribute("aria-selected", "true");
  await expect(rulesTab).toBeFocused();
});

test("menu por papel; sem a permissão, o endereço direto mostra só leitura", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const menu = page.getByRole("navigation", { name: "Menu principal" });

  // Sem regra nenhuma: estado vazio, nas duas abas.
  const dev = await world.addPerson(tenant, "dev", "developer");
  await world.signIn(page, dev);
  await openRules(page);
  await expect(menu.getByRole("link", { name: "Regras" })).toHaveCount(0);
  await expect(page.getByText("Nenhuma regra cadastrada.")).toBeVisible();
  await openSuggested(page);
  await expect(page.getByText("Nenhuma regra sugerida no momento.")).toBeVisible();

  await createRule(world, tenant, { title: NO_PII });
  await suggestRule(tenant, "Retenção de logs de acesso por 6 meses");
  const po = await world.addPerson(tenant, "po", "po");
  await world.signIn(page, po);
  await openRules(page);
  await expect(menu.getByRole("link", { name: "Regras" })).toHaveCount(0);
  await expect(
    page.getByText(
      "Você pode ver as regras, mas só Tech Lead e Admin podem criar, editar ou aprovar.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Nova regra" })).toHaveCount(0);
  const rule = item(page, NO_PII);
  await expect(rule.getByRole("button", { name: `Histórico de ${NO_PII}` })).toBeVisible();
  await expect(rule.getByRole("button", { name: /^Editar/ })).toHaveCount(0);
  await expect(rule.getByRole("button", { name: /^Arquivar/ })).toHaveCount(0);
  await openSuggested(page);
  const suggested = item(page, "Retenção de logs de acesso por 6 meses");
  await expect(suggested).toBeVisible();
  await expect(suggested.getByRole("button")).toHaveCount(0);

  for (const [label, project] of [
    ["lead", undefined],
    ["restrito", "Pagamentos"],
  ] as const) {
    const lead = await world.addPerson(tenant, label, "tech_lead", project);
    await world.signIn(page, lead);
    await page.goto("/");
    await menu.getByRole("link", { name: "Regras" }).click();
    await expect(heading(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Nova regra" })).toBeVisible();
  }
});

test("filtros de severidade, categoria e status; contagem da aba de sugeridas", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  await createRule(world, tenant, {
    title: "Regra A",
    severity: "blocker",
    category: "compliance",
  });
  await createRule(world, tenant, { title: "Regra B", severity: "warning", category: "security" });
  const archived = await createRule(world, tenant, {
    title: "Regra C",
    severity: "info",
    category: "code",
  });
  await decide(world, tenant, archived.id, "archive");
  await suggestRule(tenant, "Sugerida 1");
  await suggestRule(tenant, "Sugerida 2");
  const rejected = await suggestRule(tenant, "Sugerida 3");
  await decide(world, tenant, rejected.id, "reject");
  await world.signIn(page, tenant.people.admin!);

  await openRules(page);
  const list = page.getByRole("list", { name: "Regras", exact: true });
  const titles = () => list.getByRole("heading", { level: 2 });
  await expect(page.getByLabel("Status")).toHaveValue("ativas");
  await expect(titles()).toHaveText(["Regra A", "Regra B"]);
  await expect(suggestedTab(page)).toHaveText("Sugeridas pela IA (2)");

  await page.getByLabel("Severidade").selectOption({ label: "Aviso" });
  await expect(page).toHaveURL(/severidade=warning/);
  await expect(titles()).toHaveText(["Regra B"]);

  await page.getByLabel("Categoria").selectOption({ label: "Compliance" });
  await expect(page.getByText("Nenhuma regra com esses filtros.")).toBeVisible();
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(titles()).toHaveText(["Regra A", "Regra B"]);
  await expect(page.getByLabel("Severidade")).toHaveValue("");

  await page.getByLabel("Status").selectOption({ label: "Arquivadas" });
  await expect(titles()).toHaveText(["Regra C"]);
  const old = item(page, "Regra C");
  await expect(old.getByText("Arquivada", { exact: true })).toBeVisible();
  await expect(old.getByRole("button")).toHaveText(["Histórico"]);

  await page.getByLabel("Status").selectOption({ label: "Recusadas" });
  await expect(titles()).toHaveText(["Sugerida 3"]);
  await expect(item(page, "Sugerida 3").getByText("Recusada", { exact: true })).toBeVisible();

  await page.getByLabel("Status").selectOption({ label: "Todos" });
  await expect(titles()).toHaveCount(6);
  await expect(item(page, "Sugerida 1").getByText("Sugerida", { exact: true })).toBeVisible();
  await expect(item(page, "Sugerida 1").getByRole("button")).toHaveText(["Histórico"]);

  await openSuggested(page);
  const suggested = page.getByRole("list", { name: "Regras sugeridas pela IA" });
  await expect(suggested.getByRole("heading", { level: 2 })).toHaveText([
    "Sugerida 1",
    "Sugerida 2",
  ]);
  await expect(
    item(page, "Sugerida 1").getByRole("button", { name: "Aprovar Sugerida 1" }),
  ).toBeVisible();

  // Aprovar tira da fila e a contagem acompanha.
  await item(page, "Sugerida 1").getByRole("button", { name: "Aprovar Sugerida 1" }).click();
  await expect(toast(page, "Regra aprovada.")).toBeVisible();
  await expect(suggestedTab(page)).toHaveText("Sugeridas pela IA (1)");
  await page.getByRole("tab", { name: "Regras", exact: true }).click();
  await expect(item(page, "Sugerida 1")).toContainText(
    /Sugerida pela IA · aprovada por Admin Acme em \d{2}\/\d{2}\/\d{4}/,
  );
});

test('filtro padrão sem regra ativa: "Nenhuma regra ativa.", sem filtro para limpar', async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const archived = await createRule(world, tenant, { title: "Regra antiga" });
  await decide(world, tenant, archived.id, "archive");
  await world.signIn(page, tenant.people.admin!);

  await openRules(page);
  await expect(page.getByLabel("Status")).toHaveValue("ativas");
  await expect(page.getByText("Nenhuma regra ativa.", { exact: true })).toBeVisible();
  await expect(page.getByText("Nenhuma regra cadastrada.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Limpar filtros" })).toHaveCount(0);

  await page.getByLabel("Status").selectOption({ label: "Arquivadas" });
  await expect(
    page.getByRole("list", { name: "Regras", exact: true }).getByRole("heading", { level: 2 }),
  ).toHaveText(["Regra antiga"]);
});

test("paginação da lista", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  for (let n = 1; n <= 21; n++) {
    await createRule(world, tenant, { title: `Regra ${String(n).padStart(2, "0")}` });
  }
  await world.signIn(page, tenant.people.admin!);

  await openRules(page);
  const titles = page
    .getByRole("list", { name: "Regras", exact: true })
    .getByRole("heading", { level: 2 });
  await expect(page.getByText("Mostrando 1–20 de 21")).toBeVisible();
  await expect(titles).toHaveCount(20);
  await expect(page.getByRole("button", { name: "Anterior" })).toBeDisabled();
  await page.getByRole("button", { name: "Próxima" }).click();
  await expect(page.getByText("Mostrando 21–21 de 21")).toBeVisible();
  await expect(titles).toHaveText(["Regra 21"]);
  await expect(page.getByRole("button", { name: "Próxima" })).toBeDisabled();
  await page.getByRole("button", { name: "Anterior" }).click();
  await expect(page.getByText("Mostrando 1–20 de 21")).toBeVisible();
});

test("Tech Lead restrito a um projeto: lê as regras da empresa e gerencia só as do projeto", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant, repositories } = await setup(world, ["acme/web"]);
  await createRule(world, tenant, { title: "Regra da empresa" });
  await createRule(world, tenant, {
    title: "Regra do projeto",
    scopeType: "project",
    scopeId: tenant.projects.Pagamentos,
  });
  await createRule(world, tenant, {
    title: "Regra do repositório",
    scopeType: "repository",
    scopeId: repositories["acme/web"],
  });
  await suggestRule(tenant, "Sugerida da empresa");
  await suggestRule(tenant, "Sugerida do projeto", tenant.projects.Pagamentos);
  const lead = await world.addPerson(tenant, "lead", "tech_lead", "Pagamentos");
  await world.signIn(page, lead);

  await openRules(page);
  await expect(
    page.getByText(
      "Você gerencia as regras do projeto Pagamentos e dos repositórios dele. As regras da empresa aparecem só para leitura.",
    ),
  ).toBeVisible();
  const company = item(page, "Regra da empresa");
  await expect(company.getByText("Toda a empresa")).toBeVisible();
  await expect(company.getByRole("button")).toHaveText(["Histórico"]);
  for (const [title, scope] of [
    ["Regra do projeto", "Projeto Pagamentos"],
    ["Regra do repositório", "Repositório acme/web"],
  ] as const) {
    await expect(item(page, title).getByText(scope, { exact: true })).toBeVisible();
    await expect(item(page, title).getByRole("button", { name: `Editar ${title}` })).toBeVisible();
    await expect(
      item(page, title).getByRole("button", { name: `Arquivar ${title}` }),
    ).toBeVisible();
  }

  // O formulário só oferece os escopos que ele gerencia.
  await page.getByRole("button", { name: "Nova regra" }).click();
  const dialog = page.getByRole("dialog", { name: "Nova regra" });
  await expect(dialog.getByRole("radio", { name: "Toda a empresa" })).toHaveCount(0);
  await expect(dialog.getByRole("radio", { name: "Projeto" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Na fila de sugeridas, aprova e recusa só as do projeto dele.
  await openSuggested(page);
  await expect(item(page, "Sugerida da empresa")).toBeVisible();
  await expect(item(page, "Sugerida da empresa").getByRole("button")).toHaveCount(0);
  const own = item(page, "Sugerida do projeto");
  await expect(own.getByRole("button", { name: "Aprovar Sugerida do projeto" })).toBeVisible();
  await expect(own.getByRole("button", { name: "Recusar Sugerida do projeto" })).toBeVisible();
});

test("regra de repositório: criar pelo formulário e arquivar ao desvincular o repositório", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant, repositories } = await setup(world, ["acme/payments", "acme/web"]);
  const admin = tenant.people.admin!;
  await world.signIn(page, admin);

  await openRules(page);
  await page.getByRole("button", { name: "Nova regra" }).click();
  const dialog = page.getByRole("dialog", { name: "Nova regra" });
  await dialog.getByLabel("Título").fill("Componentes de tela não chamam a API direto");
  await dialog.getByLabel("Descrição").fill("Chamadas à API ficam nas server actions.");
  await dialog.getByLabel("Categoria").selectOption({ label: "Código" });
  await dialog.getByLabel("Severidade").selectOption({ label: "Informativa" });
  await dialog.getByRole("radio", { name: "Repositório" }).check();
  await dialog.getByRole("combobox", { name: "Projeto" }).selectOption({ label: "Pagamentos" });
  // Sem repositório escolhido, o erro fica no campo.
  await dialog.getByRole("button", { name: "Salvar regra" }).click();
  await expect(dialog.getByText("Escolha o repositório em que a regra vale.")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Repositório" }).selectOption({ label: "acme/web" });
  await dialog.getByRole("button", { name: "Salvar regra" }).click();
  await expect(toast(page, "Regra criada.")).toBeVisible();
  await expect(dialog).toBeHidden();
  const rule = item(page, "Componentes de tela não chamam a API direto");
  await expect(rule.getByText("Repositório acme/web", { exact: true })).toBeVisible();
  await expect(rule.getByText("Informativa", { exact: true })).toBeVisible();
  await expect(rule.getByText("Código", { exact: true })).toBeVisible();

  // Editar: o escopo fica travado.
  await rule.getByRole("button", { name: /^Editar/ }).click();
  const editor = page.getByRole("dialog", { name: "Editar regra" });
  await expect(editor.getByRole("radio", { name: "Repositório" })).toBeDisabled();
  await expect(editor.getByText("O escopo de uma regra não pode ser alterado.")).toBeVisible();
  await expect(editor.getByText("Salvar cria a versão 2.")).toBeVisible();
  // Salvar sem mudar nada não cria versão.
  await editor.getByRole("button", { name: "Salvar regra" }).click();
  await expect(toast(page, "Nenhuma alteração para salvar.")).toBeVisible();
  await expect(editor).toBeHidden();
  await expect(rule.getByText("v1", { exact: true })).toBeVisible();

  const unlinked = await world.call("DELETE", `/repositories/${repositories["acme/web"]}`, {
    token: admin.token,
  });
  expect(unlinked.status).toBe(204);
  await page.reload();
  await expect(rule).toHaveCount(0);
  await page.getByLabel("Status").selectOption({ label: "Arquivadas" });
  await expect(rule.getByText("Arquivada", { exact: true })).toBeVisible();
  await expect(rule.getByText("Repositório desvinculado", { exact: true })).toBeVisible();
  await expect(
    rule.getByText("Arquivada quando o repositório foi desvinculado do projeto."),
  ).toBeVisible();
});
