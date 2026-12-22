// Steps de RF-025 (auditoria), feature 015. A tela é só leitura: os cenários montam o histórico pelo fluxo real
// das features 011 a 014 e conferem o que o Auditor vê. Os eventos vêm de `GET /audit-events` com o token de
// quem olha, para comparar com a tela.
import AxeBuilder from "@axe-core/playwright";
import { auditEventLabel } from "@issue-pilot/contracts";
import { expect, type Locator, type Page } from "@playwright/test";
// Primeiro o cli.steps, como em pr.steps.ts: os módulos `*.shared` dependem uns dos outros em ciclo, e este
// arquivo é o primeiro que o gerador carrega (ordem alfabética).
import "./cli.steps.js";
import { Given, Then, When, type Person, type World } from "./fixtures.js";
import {
  BLOCKER_FEEDBACK,
  BLOCKER_RULE,
  KEY,
  latestFeedback,
  pendingOverride,
  personWithRole,
  runFeedbackCommand,
} from "./feedback.shared.js";
import { approvedWithThreeTasks } from "./implementacao.shared.js";
import { intakeSetup } from "./intake.shared.js";
import { inPrDraft } from "./pr.shared.js";

const AUDIT_PATH = "/auditoria";

interface EventBody {
  id: string;
  eventType: string;
  actorType: string;
  actorId: string | null;
  actorName: string | null;
  onBehalfOf: { id: string; name: string } | null;
  projectId: string | null;
  issueKey: string | null;
  specVersion: number | null;
  citedRules: Array<{ title: string; version: number }>;
  occurredAt: string;
}

/** axe no painel aberto, com os blocos do evento (feedback, conflitos, override, gate, regras). */
async function expectAccessibleDetail(page: Page, label: string) {
  await page.mouse.move(0, 0);
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, `${label}: ${serious.map((v) => `${v.id}: ${v.help}`).join("; ")}`).toEqual([]);
}

/** Dia de São Paulo (`AAAA-MM-DD`), a tantos dias de hoje. */
const saoPauloDay = (offset: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(
    new Date(Date.now() + offset * 24 * 60 * 60 * 1000),
  );

/** Quem olha a auditoria no cenário (o Auditor, salvo quando o cenário diz outra pessoa). */
const viewer = (world: World) => world.data.auditViewer as Person;

/** Todos os eventos que a pessoa enxerga com esses filtros, página a página. */
async function eventsFor(
  world: World,
  person: Person,
  query: Record<string, string> = {},
): Promise<EventBody[]> {
  const events: EventBody[] = [];
  for (let page = 1; ; page += 1) {
    const search = new URLSearchParams({ ...query, page: String(page), pageSize: "100" });
    const res = await world.call<{ data: EventBody[]; meta: { total: number } }>(
      "GET",
      `/audit-events?${search.toString()}`,
      { token: person.token },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    events.push(...res.body.data);
    if (events.length >= res.body.meta.total || res.body.data.length === 0) return events;
  }
}

/** Abre a tela com a sessão de quem olha (a saída do CLI deixa de valer para "vejo"). */
async function openAudit(world: World, page: Page, query = ""): Promise<void> {
  world.data.cliOutput = undefined;
  await world.signIn(page, viewer(world));
  await page.goto(`${AUDIT_PATH}${query}`);
  await expect(page.getByRole("heading", { level: 1, name: "Auditoria" })).toBeVisible();
}

const rows = (page: Page): Locator =>
  page
    .getByRole("table")
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });

/** Data e hora como a tela mostra: America/Sao_Paulo, com segundos. */
const saoPaulo = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
    timeStyle: "medium",
  }).format(new Date(iso));

async function approveOverride(world: World): Promise<void> {
  const lead = await personWithRole(world, "lider", "tech_lead");
  const decided = await world.call(
    "POST",
    `/overrides/${world.data.overrideId as string}/decision`,
    {
      token: lead.token,
      body: { decision: "approved" },
    },
  );
  expect(decided.status, JSON.stringify(decided.body)).toBe(200);
}

// ── Preparação ──

Given("que sou Auditor", async ({ world }) => {
  const tenant = world.meTenant ?? (await world.createTenant("Acme"));
  world.meTenant = tenant;
  // Não vira `world.me`: o dev do fluxo (intakeSetup) é outra pessoa, e o Auditor só olha.
  world.data.auditViewer = await world.addPerson(tenant, "auditora", "auditor");
});

Given(
  '"PAG-42" passou por spec v1, feedback recusado, override aprovado, spec v2, aprovação do CP1, gates e PR',
  async ({ world }) => {
    await pendingOverride(world);
    await approveOverride(world);
    await runFeedbackCommand(world, { key: KEY, apply: true });
    await approvedWithThreeTasks(world);
    await inPrDraft(world);
  },
);

Given("um override aprovado em {string}", async ({ world }, _key: string) => {
  await pendingOverride(world);
  await approveOverride(world);
});

Given("um Tech Lead com papel só em {string}", async ({ world }, project: string) => {
  const tenant = await world.createTenant("Acme");
  world.meTenant = tenant;
  const admin = tenant.people.admin!.token;
  for (const name of [project, "Checkout"]) {
    const created = await world.call<{ id: string }>("POST", "/projects", {
      token: admin,
      body: { name, issueTrackerProjectKey: null },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    tenant.projects[name] = created.body.id;
  }
  const rule = await world.call("POST", "/rules", {
    token: admin,
    body: {
      title: "Toda rota pública exige autenticação",
      description: "Rotas novas nascem atrás do guard.",
      category: "security",
      severity: "blocker",
      scopeType: "tenant",
      scopeId: null,
    },
  });
  expect(rule.status, JSON.stringify(rule.body)).toBe(201);
  world.data.auditViewer = await world.addPerson(tenant, "lider", "tech_lead", project);
  world.data.auditProject = project;
});

// ── Ações ──

When("abro a auditoria", async ({ world, page }) => {
  await openAudit(world, page);
});

When("abre a auditoria", async ({ world, page }) => {
  await openAudit(world, page);
});

When("filtro a auditoria por {string}", async ({ world, page }, key: string) => {
  await openAudit(world, page);
  await page.getByRole("textbox", { name: "Tarefa" }).fill(key);
  await page.getByRole("button", { name: "Filtrar" }).click();
  await expect(page).toHaveURL(new RegExp(`tarefa=${key}`));
  world.data.auditQuery = { issueKey: key };
});

When(
  "filtro pelo tipo {string} nos últimos {int} dias",
  async ({ world, page }, eventType: string, days: number) => {
    await openAudit(world, page);
    const day = saoPauloDay;
    // Campo de busca: digita parte do rótulo e escolhe a opção na lista.
    const label = auditEventLabel(eventType);
    await page.getByRole("combobox", { name: "Tipo de evento" }).fill(label.slice(0, 8));
    await page.getByRole("option", { name: label, exact: true }).click();
    const period = page.getByRole("group", { name: "Período" });
    await period.getByLabel("De").fill(day(-days));
    await period.getByLabel("Até").fill(day(0));
    await page.getByRole("button", { name: "Filtrar" }).click();
    await expect(page).toHaveURL(new RegExp(`tipo=${eventType}`));
    await expect(page).toHaveURL(new RegExp(`de=${day(-days)}.*ate=${day(0)}`));
    // O mesmo período para a API: do começo do primeiro dia ao fim de hoje, em São Paulo.
    world.data.auditQuery = {
      eventType,
      from: `${day(-days)}T00:00:00-03:00`,
      to: `${day(1)}T00:00:00-03:00`,
    };
  },
);

When("abro um evento {string} recusado", async ({ world, page }, eventType: string) => {
  await openAudit(world, page, `?tarefa=${KEY}&tipo=${eventType}`);
  await rows(page)
    .first()
    .getByRole("link", { name: /^Ver detalhes/ })
    .click();
  await expect(page.getByRole("dialog", { name: "Detalhe do evento" })).toBeVisible();
});

When("abro um evento gerado pelo agente {string}", async ({ world, page }, agent: string) => {
  await openAudit(world, page, `?tarefa=${KEY}&ator=${agent}`);
  await rows(page)
    .first()
    .getByRole("link", { name: /^Ver detalhes/ })
    .click();
  await expect(page.getByRole("dialog", { name: "Detalhe do evento" })).toBeVisible();
  world.data.auditQuery = { issueKey: KEY, actorId: agent };
});

When("filtro por um período sem eventos", async ({ world, page }) => {
  await openAudit(world, page);
  const period = page.getByRole("group", { name: "Período" });
  await period.getByLabel("De").fill("2020-01-01");
  await period.getByLabel("Até").fill("2020-01-31");
  await page.getByRole("button", { name: "Filtrar" }).click();
  await expect(page).toHaveURL(/de=2020-01-01/);
});

When("chamo GET \\/audit-events", async ({ world }) => {
  await world.call("GET", "/audit-events", { token: world.me!.token });
});

// ── Conferências ──

Then(
  "vejo os eventos em ordem cronológica com data\\/hora em America\\/Sao_Paulo, ator, tipo, versão da spec e regra citada",
  async ({ world, page }) => {
    const events = await eventsFor(world, viewer(world), { issueKey: KEY });
    const types = events.map((event) => event.eventType);
    // O que o cenário diz que aconteceu, na ordem em que aconteceu.
    const expected = [
      "spec.version_created",
      "feedback.submitted",
      "override.requested",
      "override.decided",
      "spec.version_created",
      "checkpoint.approved",
      "gate.recorded",
      "pull_request.opened",
    ];
    let cursor = -1;
    for (const type of expected) {
      cursor = types.indexOf(type, cursor + 1);
      expect(cursor, `${type} fora de ordem em ${types.join(", ")}`).toBeGreaterThan(-1);
    }
    const times = events.map((event) => Date.parse(event.occurredAt));
    expect(times).toEqual([...times].sort((a, b) => a - b));

    await expect(page.getByRole("columnheader").filter({ hasText: /\S/ })).toHaveText([
      "Data e hora",
      "Ator",
      "Evento",
      "Tarefa",
      "Versão da spec",
      "Regra citada",
      "Detalhes",
    ]);
    const shown = rows(page);
    await expect(shown).toHaveCount(Math.min(events.length, 20));
    const dev = (await intakeSetup(world)).dev;
    // Primeira linha: o evento mais antigo da tarefa, com a hora de São Paulo.
    await expect(shown.first()).toContainText(saoPaulo(events[0]!.occurredAt));
    const feedback = events.find((event) => event.eventType === "feedback.submitted")!;
    const feedbackRow = shown.filter({ hasText: "Feedback enviado" }).first();
    await expect(feedbackRow).toContainText(saoPaulo(feedback.occurredAt));
    await expect(feedbackRow).toContainText(dev.name);
    await expect(feedbackRow).toContainText(KEY);
    await expect(feedbackRow).toContainText(`${BLOCKER_RULE} (v3)`);
    const specRow = shown.filter({ hasText: "Spec gerada" }).first();
    await expect(specRow).toContainText("v1");
    await expect(specRow).toContainText(`Agente: spec-writer (executado por ${dev.name})`);
  },
);

Then("vejo só as decisões de override do período", async ({ world, page }) => {
  const query = world.data.auditQuery as Record<string, string>;
  expect(query.eventType).toBe("override.decided");
  const events = await eventsFor(world, viewer(world), query);
  expect(events.length).toBeGreaterThan(0);
  const shown = rows(page);
  await expect(shown).toHaveCount(events.length);
  for (const row of await shown.all()) await expect(row).toContainText("Override decidido");

  // O detalhe de uma decisão, com o bloco "Override".
  await shown
    .first()
    .getByRole("link", { name: /^Ver detalhes/ })
    .click();
  const detail = page.getByRole("dialog", { name: "Detalhe do evento" });
  await expect(detail.getByRole("heading", { name: "Override" })).toBeVisible();
  await expectAccessibleDetail(page, "detalhe do override");

  // O período conta: as decisões são de hoje, e o mesmo tipo até ontem não mostra nenhuma.
  await page.goto(`${AUDIT_PATH}?tipo=override.decided&ate=${saoPauloDay(-1)}`);
  await expect(
    page.getByText("Nenhum evento encontrado para os filtros escolhidos."),
  ).toBeVisible();
});

Then(
  "vejo o texto do feedback, a regra com versão e a explicação do conflito",
  async ({ world, page }) => {
    const feedback = await latestFeedback(world);
    const explanation = feedback.conflicts[0]!.explanation;
    expect(explanation).toMatch(/\S/);
    const detail = page.getByRole("dialog", { name: "Detalhe do evento" });
    await expect(detail).toContainText(BLOCKER_FEEDBACK);
    await expect(detail).toContainText(`${BLOCKER_RULE} (v3)`);
    await expect(detail).toContainText(explanation);
    await expectAccessibleDetail(page, "detalhe do feedback recusado");
  },
);

Then(
  "o ator aparece como {string} junto do dev que rodou o comando",
  async ({ world, page }, actor: string) => {
    const dev = (await intakeSetup(world)).dev;
    const events = await eventsFor(
      world,
      viewer(world),
      world.data.auditQuery as Record<string, string>,
    );
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.actorType).toBe("agent");
      expect(event.onBehalfOf?.name).toBe(dev.name);
    }
    const text = `${actor} (executado por ${dev.name})`;
    // Com o painel aberto o resto da tela fica fora da árvore de acessibilidade: primeiro o painel, depois a linha.
    const detail = page.getByRole("dialog", { name: "Detalhe do evento" });
    await expect(detail).toContainText(text);
    await expectAccessibleDetail(page, "detalhe do gate");
    await detail.getByRole("link", { name: "Fechar", exact: true }).click();
    await expect(detail).toBeHidden();
    await expect(rows(page).first()).toContainText(text);
  },
);

Then(
  "vê apenas eventos de {string} e eventos do tenant sem projeto que a permissão dele cobre",
  async ({ world, page }, project: string) => {
    const tenant = world.meTenant!;
    const projectId = tenant.projects[project]!;
    const mine = await eventsFor(world, viewer(world));
    const all = await eventsFor(world, tenant.people.admin!);
    expect(all.length).toBeGreaterThan(mine.length);
    for (const event of mine) {
      if (event.projectId === null) expect(event.eventType).toMatch(/^rule\./);
      else expect(event.projectId).toBe(projectId);
    }
    const types = mine.map((event) => event.eventType);
    expect(types).toContain("project.created");
    expect(types).toContain("rule.version_created");
    // O Admin vê o que o Tech Lead restrito não vê: o outro projeto e os eventos de usuários.
    expect(all.some((event) => event.projectId === tenant.projects.Checkout)).toBe(true);
    expect(all.map((event) => event.eventType)).toContain("invitation.created");

    const shown = rows(page);
    await expect(shown).toHaveCount(mine.length);
    await expect(shown.filter({ hasText: "Regra alterada" })).toHaveCount(1);
    await expect(shown.filter({ hasText: "Projeto criado" })).toHaveCount(1);
    await expect(shown.filter({ hasText: "Convite enviado" })).toHaveCount(0);
    // O filtro de projeto só oferece o projeto dele.
    await expect(page.getByRole("combobox", { name: "Projeto" }).getByRole("option")).toHaveText([
      "Todos",
      project,
    ]);
  },
);

Then("a tela não tem nenhuma ação de alteração", async ({ page }) => {
  const main = page.getByRole("main");
  await expect(rows(page).first()).toBeVisible();
  // Os únicos controles são os filtros (formulário GET) e os links de detalhe e de página.
  await expect(main.getByRole("button")).toHaveText(["Filtrar"]);
  await expect(main.locator("form")).toHaveCount(1);
  await expect(main.locator("form")).toHaveAttribute("method", "get");
  await rows(page)
    .first()
    .getByRole("link", { name: /^Ver detalhes/ })
    .click();
  const detail = page.getByRole("dialog", { name: "Detalhe do evento" });
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("button")).toHaveCount(0);
  await expect(detail.getByRole("textbox")).toHaveCount(0);
});

Then("o item {string} não aparece no meu menu", async ({ page }, item: string) => {
  await page.goto("/");
  const menu = page.getByRole("navigation", { name: "Menu principal" });
  await expect(menu.getByRole("link", { name: "Início" })).toBeVisible();
  await expect(menu.getByRole("link", { name: item })).toHaveCount(0);
  // Pelo endereço, quem não tem `audit.read` volta ao Início.
  await page.goto(AUDIT_PATH);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "Auditoria" })).toHaveCount(0);
});

// RF-030 (primeiros passos): o Auditor como quem usa o console.
Given("que sou Auditor no console", async ({ world, page }) => {
  world.me = await world.addPerson(world.meTenant!, "auditora", "auditor");
  await world.signIn(page, world.me);
});
