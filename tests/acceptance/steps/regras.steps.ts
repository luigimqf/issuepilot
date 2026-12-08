// Steps de RF-009 (regras), feature 005.
// Os cenários que não declaram papel rodam como Tech Lead.
import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  RULE_CATEGORY_LABELS,
  RULE_SEVERITY_LABELS,
  type RuleCategory,
  type RuleSeverity,
} from "@issue-pilot/contracts";
import { rulesRepo } from "@issue-pilot/db";
import { Given, Then, When, type World } from "./fixtures.js";

interface RuleBody {
  id: string;
  currentVersionId: string;
  status: string;
  title: string;
  currentVersion: number;
  severity: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  sourceDocumentVersionId?: string | null;
  sourceDocument?: { documentId: string; title: string; version: number } | null;
}

interface RuleSeed {
  title: string;
  severity?: string;
  scopeType?: "tenant" | "project" | "repository";
  scopeId?: string | null;
}

const DEFAULT_TITLE = "Nunca registrar dados pessoais em logs";
const DESCRIPTION = "Logs não podem conter CPF, e-mail ou telefone.";

const adminToken = (world: World) => world.meTenant!.people.admin!.token;

/** Pessoa que age na tela: a do cenário ou, sem ela, um Tech Lead. */
async function actor(world: World, page: Page) {
  if (!world.me) {
    world.me = await world.addPerson(world.meTenant!, "lead", "tech_lead");
    await world.signIn(page, world.me);
  }
  return world.me;
}

async function createRuleViaApi(world: World, seed: RuleSeed): Promise<RuleBody> {
  const created = await world.call<RuleBody>("POST", "/rules", {
    token: adminToken(world),
    body: {
      title: seed.title,
      description: DESCRIPTION,
      category: "compliance",
      severity: seed.severity ?? "blocker",
      scopeType: seed.scopeType ?? "tenant",
      scopeId: seed.scopeId ?? null,
    },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  world.data.rule = created.body;
  return created.body;
}

async function decideViaApi(world: World, ruleId: string, action: string) {
  const res = await world.call("POST", `/rules/${ruleId}/decision`, {
    token: adminToken(world),
    body: { action },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

/** Regra sugerida a partir de "politica-lgpd.pdf" v1, como o worker grava depois de indexar (feature 006). */
async function suggestRule(world: World, title: string): Promise<RuleBody> {
  const tenantId = world.meTenant!.id;
  const source = await world.seedDocumentVersion(world.meTenant!);
  const sourceDocumentVersionId = source.versionId;
  const row = await world.db.withTenant(tenantId, (tx) =>
    rulesRepo.insertSuggestedRule(tx, {
      id: randomUUID(),
      versionId: randomUUID(),
      tenantId,
      scopeType: "tenant",
      scopeId: null,
      title,
      description: "Todo tratamento de dado pessoal indica a base legal.",
      category: "compliance",
      severity: "blocker",
      sourceDocumentVersionId,
    }),
  );
  const rule = { id: row.id, title, sourceDocumentVersionId } as RuleBody;
  world.data.rule = rule;
  return rule;
}

async function fetchRule(world: World, ruleId: string): Promise<RuleBody> {
  const res = await world.call<RuleBody>("GET", `/rules/${ruleId}`, { token: adminToken(world) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function activeTitles(world: World): Promise<string[]> {
  const res = await world.call<{ data: RuleBody[] }>("GET", "/rules?status=active&pageSize=100", {
    token: adminToken(world),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.map((rule) => rule.title);
}

/** Projeto com `acme/payments` vinculado (GitHub fake), para consultar as regras efetivas. */
async function linkRepository(world: World): Promise<string> {
  const tenant = world.meTenant!;
  const token = adminToken(world);
  const project = await world.call<{ id: string }>("POST", "/projects", {
    token,
    body: { name: "Pagamentos" },
  });
  expect(project.status, JSON.stringify(project.body)).toBe(201);
  tenant.projects.Pagamentos = project.body.id;
  expect((await world.connectIntegration(tenant, "github")).resultado).toBe("conectado");
  const available = await world.call<{ data: Array<{ externalId: string; fullName: string }> }>(
    "GET",
    "/integrations/git/repositories",
    { token },
  );
  const repo = available.body.data.find((r) => r.fullName === "acme/payments")!;
  const linked = await world.call<{ id: string }>(
    "POST",
    `/projects/${project.body.id}/repositories`,
    { token, body: { externalId: repo.externalId } },
  );
  expect(linked.status, JSON.stringify(linked.body)).toBe(201);
  return linked.body.id;
}

/** Títulos das regras efetivas do repositório (o que o MCP `get_rules` devolve). */
async function effectiveTitles(world: World, repositoryId: string): Promise<string[]> {
  const res = await world.call<{ data: RuleBody[] }>(
    "GET",
    `/rules?effectiveForRepositoryId=${repositoryId}&pageSize=100`,
    { token: adminToken(world) },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.map((rule) => rule.title);
}

async function ruleByTitle(world: World, title: string): Promise<RuleBody | undefined> {
  const res = await world.call<{ data: RuleBody[] }>("GET", "/rules?pageSize=100", {
    token: adminToken(world),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.find((rule) => rule.title === title);
}

const currentRule = (world: World) => world.data.rule as RuleBody;

async function openRules(page: Page) {
  await page.goto("/regras");
  await expect(page.getByRole("heading", { level: 1, name: "Regras" })).toBeVisible();
}

const ruleItem = (page: Page, title: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { level: 2, name: title, exact: true }) });
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });

async function openNewRule(page: Page): Promise<Locator> {
  await openRules(page);
  await page.getByRole("button", { name: "Nova regra" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Nova regra" });
  await expect(dialog).toBeVisible();
  return dialog;
}

const save = (dialog: Locator) => dialog.getByRole("button", { name: "Salvar regra" }).click();

const SCOPE_RADIOS: Record<string, string> = {
  tenant: "Toda a empresa",
  projeto: "Projeto",
  project: "Projeto",
};

async function openSuggested(page: Page) {
  await openRules(page);
  const tab = page.getByRole("tab", { name: /^Sugeridas pela IA/ });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

// ── Criar regra blocker ──
When(
  "crio {string}, categoria {string}, severidade {string}, escopo {string}",
  async ({ world, page }, title: string, category: string, severity: string, scope: string) => {
    await actor(world, page);
    const dialog = await openNewRule(page);
    await dialog.getByLabel("Título").fill(title);
    await dialog.getByLabel("Descrição").fill(DESCRIPTION);
    await dialog
      .getByLabel("Categoria")
      .selectOption({ label: RULE_CATEGORY_LABELS[category as RuleCategory] });
    await dialog
      .getByLabel("Severidade")
      .selectOption({ label: RULE_SEVERITY_LABELS[severity as RuleSeverity] });
    await dialog.getByRole("radio", { name: SCOPE_RADIOS[scope]! }).check();
    await save(dialog);
    world.data.rule = { title };
  },
);

Then("a regra está ativa na versão {int}", async ({ world, page }, version: number) => {
  const { title } = currentRule(world);
  await expect(ruleItem(page, title).getByText(`v${version}`, { exact: true })).toBeVisible();
  const rule = await ruleByTitle(world, title);
  expect(rule).toMatchObject({ status: "active", currentVersion: version, severity: "blocker" });
  // O passo "um evento ... é gravado" confere o evento desta regra, nesta versão, por quem a criou.
  world.data.expectedEvent = {
    actorType: "user",
    ruleVersionIds: [rule!.currentVersionId],
    payload: expect.objectContaining({ ruleId: rule!.id }),
  };
});
// "um evento {string} é gravado" vem de usuarios.steps.ts.

// ── Campos obrigatórios e escopo ──
When("tento salvar uma regra sem título", async ({ world, page }) => {
  await actor(world, page);
  const dialog = await openNewRule(page);
  await dialog.getByLabel("Descrição").fill(DESCRIPTION);
  await save(dialog);
});

When(
  "escolho o escopo {string} sem selecionar um projeto",
  async ({ world, page }, scope: string) => {
    await actor(world, page);
    const dialog = await openNewRule(page);
    await dialog.getByLabel("Título").fill(DEFAULT_TITLE);
    await dialog.getByLabel("Descrição").fill(DESCRIPTION);
    await dialog.getByRole("radio", { name: SCOPE_RADIOS[scope]! }).check();
    await save(dialog);
  },
);

// ── Editar cria nova versão ──
Given("a regra ativa na versão {int}", async ({ world }, version: number) => {
  const rule = await createRuleViaApi(world, { title: DEFAULT_TITLE });
  expect(rule).toMatchObject({ status: "active", currentVersion: version });
});

When("altero a severidade para {string}", async ({ world, page }, severity: string) => {
  await actor(world, page);
  const { title } = currentRule(world);
  await openRules(page);
  await ruleItem(page, title)
    .getByRole("button", { name: `Editar ${title}` })
    .click();
  const dialog = page.getByRole("dialog", { name: "Editar regra" });
  await dialog
    .getByLabel("Severidade")
    .selectOption({ label: RULE_SEVERITY_LABELS[severity as RuleSeverity] });
  await save(dialog);
  // A server action termina antes de o cenário seguir (um goto logo depois a cortaria).
  await expect(dialog).toBeHidden();
  world.data.severity = severity;
});

Then("a regra passa para a versão {int}", async ({ world, page }, version: number) => {
  const { id, title } = currentRule(world);
  await expect(toast(page, `Regra atualizada. Agora na versão ${version}.`)).toBeVisible();
  await expect(ruleItem(page, title).getByText(`v${version}`, { exact: true })).toBeVisible();
  expect(await fetchRule(world, id)).toMatchObject({
    status: "active",
    currentVersion: version,
    severity: world.data.severity,
  });
});

Then(
  "o histórico mostra as versões {int} e {int} com autor e data",
  async ({ world, page }, first: number, second: number) => {
    const { title } = currentRule(world);
    await ruleItem(page, title)
      .getByRole("button", { name: `Histórico de ${title}` })
      .click();
    const dialog = page.getByRole("dialog", { name: "Histórico de versões" });
    const versions = dialog.getByRole("listitem");
    await expect(versions).toHaveCount(2);
    const date = String.raw`\d{2}/\d{2}/\d{4},? \d{2}:\d{2}`;
    // Da mais nova para a mais antiga: a edição é de quem age no cenário; a criação, do Tenant Admin.
    await expect(versions.nth(0)).toContainText(`Versão ${second}`);
    await expect(versions.nth(0)).toContainText(new RegExp(`${world.me!.name} · ${date}`));
    await expect(versions.nth(0)).toContainText("Aviso");
    await expect(versions.nth(1)).toContainText(`Versão ${first}`);
    await expect(versions.nth(1)).toContainText(
      new RegExp(`${world.meTenant!.people.admin!.name} · ${date}`),
    );
    await expect(versions.nth(1)).toContainText("Bloqueante");
  },
);

// ── Regras efetivas para um repositório ──
Given(
  "uma regra de tenant, uma do projeto {string} e uma do repositório {string}",
  async ({ world }, project: string, repository: string) => {
    const tenant = world.meTenant!;
    const token = adminToken(world);
    const created = await world.call<{ id: string }>("POST", "/projects", {
      token,
      body: { name: project },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    tenant.projects[project] = created.body.id;
    expect((await world.connectIntegration(tenant, "github")).resultado).toBe("conectado");
    const available = await world.call<{ data: Array<{ externalId: string; fullName: string }> }>(
      "GET",
      "/integrations/git/repositories",
      { token },
    );
    const repositories: Record<string, string> = {};
    for (const fullName of ["acme/payments", repository]) {
      const repo = available.body.data.find((r) => r.fullName === fullName)!;
      const linked = await world.call<{ id: string }>(
        "POST",
        `/projects/${created.body.id}/repositories`,
        { token, body: { externalId: repo.externalId } },
      );
      expect(linked.status, JSON.stringify(linked.body)).toBe(201);
      repositories[fullName] = linked.body.id;
    }
    world.data.repositories = repositories;

    await createRuleViaApi(world, { title: "Regra de tenant" });
    await createRuleViaApi(world, {
      title: "Regra do projeto",
      scopeType: "project",
      scopeId: created.body.id,
    });
    await createRuleViaApi(world, {
      title: `Regra de ${repository}`,
      scopeType: "repository",
      scopeId: repositories[repository],
    });
    // As que não podem aparecer: arquivada, recusada e sugerida.
    const archived = await createRuleViaApi(world, { title: "Regra arquivada" });
    await decideViaApi(world, archived.id, "archive");
    const rejected = await suggestRule(world, "Regra recusada");
    await decideViaApi(world, rejected.id, "reject");
    await suggestRule(world, "Regra sugerida");
  },
);

When(
  /^consulto as regras efetivas de "([^"]*)" \(projeto "([^"]*)"\)$/,
  async ({ world, page }, repository: string, _project: string) => {
    const me = await actor(world, page);
    const repositoryId = (world.data.repositories as Record<string, string>)[repository];
    const res = await world.call<{ data: RuleBody[] }>(
      "GET",
      `/rules?effectiveForRepositoryId=${repositoryId}&pageSize=100`,
      { token: me.token },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    world.data.effective = res.body.data.map((rule) => rule.title);
  },
);

Then(
  "recebo a regra de tenant e a do projeto, sem a de {string}",
  async ({ world }, repository: string) => {
    const titles = world.data.effective as string[];
    expect(titles).toContain("Regra de tenant");
    expect(titles).toContain("Regra do projeto");
    expect(titles).not.toContain(`Regra de ${repository}`);
  },
);

Then("regras arquivadas, recusadas ou sugeridas não aparecem", async ({ world }) => {
  expect([...(world.data.effective as string[])].sort()).toEqual([
    "Regra de tenant",
    "Regra do projeto",
  ]);
});

// ── Sugeridas ──
Given(
  /^uma regra "sugerida" pela IA a partir de "([^"]*)" v(\d+)$/,
  async ({ world }, _document: string, _version: string) => {
    await suggestRule(world, "Dados pessoais só com base legal registrada");
  },
);

When("um Tech Lead aprova", async ({ world, page }) => {
  await actor(world, page);
  const { title } = currentRule(world);
  await openSuggested(page);
  await ruleItem(page, title)
    .getByRole("button", { name: `Aprovar ${title}` })
    .click();
  await expect(toast(page, "Regra aprovada.")).toBeVisible();
});

Then("a regra fica ativa, com aprovador e documento de origem registrados", async ({ world }) => {
  const seeded = currentRule(world);
  const rule = await fetchRule(world, seeded.id);
  expect(rule).toMatchObject({
    status: "active",
    currentVersion: 1,
    approvedBy: world.me!.id,
    sourceDocumentVersionId: seeded.sourceDocumentVersionId,
    // Feature 006: o documento e a versão de origem vêm resolvidos.
    sourceDocument: { title: "politica-lgpd.pdf", version: 1 },
  });
  expect(rule.approvedAt).toBeTruthy();
});

When("um Admin recusa uma regra sugerida", async ({ world, page }) => {
  const { title } = await suggestRule(world, "Retenção de logs de acesso por 6 meses");
  world.me = world.meTenant!.people.admin!;
  await world.signIn(page, world.me);
  await openSuggested(page);
  await ruleItem(page, title)
    .getByRole("button", { name: `Recusar ${title}` })
    .click();
  const dialog = page.getByRole("dialog", { name: "Recusar regra sugerida?" });
  await dialog.getByRole("button", { name: "Recusar" }).click();
  await expect(toast(page, "Regra recusada.")).toBeVisible();
});

Then(/^ela fica "recusada" e não vale em nenhuma spec$/, async ({ world, page }) => {
  const { id, title } = currentRule(world);
  expect((await fetchRule(world, id)).status).toBe("rejected");
  expect(await activeTitles(world)).not.toContain(title);
  // As regras efetivas de um repositório (o que a spec usa) trazem a regra ativa de tenant, não a recusada.
  const repositoryId = await linkRepository(world);
  await createRuleViaApi(world, { title: "Regra de tenant que vale" });
  const effective = await effectiveTitles(world, repositoryId);
  expect(effective).toContain("Regra de tenant que vale");
  expect(effective).not.toContain(title);
  await expect(ruleItem(page, title)).toHaveCount(0);
});

// ── PO não gerencia regras ──
When(/^chamo POST \/rules$/, async ({ world }) => {
  await world.call("POST", "/rules", {
    token: world.me!.token,
    body: {
      title: DEFAULT_TITLE,
      description: DESCRIPTION,
      category: "compliance",
      severity: "blocker",
      scopeType: "tenant",
    },
  });
});

// ── Regras em conflito ──
Given("a regra {string} e a regra {string}", async ({ world }, first: string, second: string) => {
  await createRuleViaApi(world, { title: first, severity: "warning" });
  world.data.conflict = [first, second];
});

When("a segunda é salva", async ({ world, page }) => {
  await actor(world, page);
  const [, second] = world.data.conflict as [string, string];
  const dialog = await openNewRule(page);
  await dialog.getByLabel("Título").fill(second);
  await dialog.getByLabel("Descrição").fill(DESCRIPTION);
  await save(dialog);
  await expect(toast(page, "Regra criada.")).toBeVisible();
  await expect(dialog).toBeHidden();
});

Then(
  /^as duas aparecem com o aviso "Possível conflito com a regra \{título\} \(v\{n\}\)\." e a explicação$/,
  async ({ world, page, $test }) => {
    $test.setTimeout(60_000);
    const [first, second] = world.data.conflict as [string, string];
    const warning = (title: string) => ruleItem(page, title).getByRole("note");
    // A checagem roda no worker depois do commit: o aviso aparece ao recarregar a lista.
    await expect(async () => {
      await page.reload();
      await expect(warning(second)).toBeVisible({ timeout: 1_000 });
      await expect(warning(first)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
    await expect(warning(second)).toContainText(`Possível conflito com a regra ${first} (v1).`);
    await expect(warning(first)).toContainText(`Possível conflito com a regra ${second} (v1).`);
    for (const title of [first, second]) {
      await expect(warning(title)).toContainText(/o CPF é um dado pessoal/);
    }
  },
);

// ── Arquivar ──
Given("uma regra ativa", async ({ world }) => {
  const repositoryId = await linkRepository(world);
  world.data.repositoryId = repositoryId;
  await createRuleViaApi(world, { title: DEFAULT_TITLE });
  // Antes de arquivar, ela vale para o repositório.
  expect(await effectiveTitles(world, repositoryId)).toContain(DEFAULT_TITLE);
});

When("a arquivo", async ({ world, page }) => {
  await actor(world, page);
  const { title } = currentRule(world);
  await openRules(page);
  await ruleItem(page, title)
    .getByRole("button", { name: `Arquivar ${title}` })
    .click();
  const dialog = page.getByRole("dialog", { name: "Arquivar regra?" });
  await dialog.getByRole("button", { name: "Arquivar" }).click();
  await expect(toast(page, "Regra arquivada.")).toBeVisible();
});

Then(
  "ela some das regras efetivas e suas versões continuam consultáveis",
  async ({ world, page }) => {
    const { id, title } = currentRule(world);
    expect((await fetchRule(world, id)).status).toBe("archived");
    expect(await activeTitles(world)).not.toContain(title);
    expect(await effectiveTitles(world, world.data.repositoryId as string)).not.toContain(title);
    const versions = await world.call<{ data: unknown[] }>("GET", `/rules/${id}/versions`, {
      token: adminToken(world),
    });
    expect(versions.status).toBe(200);
    expect(versions.body.data).toHaveLength(1);

    // Na tela: fora das ativas, e o histórico da arquivada continua abrindo.
    await expect(ruleItem(page, title)).toHaveCount(0);
    await page.getByLabel("Status").selectOption({ label: "Arquivadas" });
    await ruleItem(page, title)
      .getByRole("button", { name: `Histórico de ${title}` })
      .click();
    const dialog = page.getByRole("dialog", { name: "Histórico de versões" });
    await expect(dialog.getByRole("listitem")).toHaveCount(1);
    await expect(dialog).toContainText("Versão 1");
  },
);
