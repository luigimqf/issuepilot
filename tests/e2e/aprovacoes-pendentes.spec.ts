// T30–T32 (feature 012) — tela Aprovações pendentes (mockup aprovado em design/telas/aprovacoes-pendentes.html).
// Os cenários da spec ficam no aceite (RF-019 e RF-020); aqui, acessibilidade nos dois temas, o selo do menu,
// as abas por permissão, a largura estreita e as capturas para a conferência visual com o mockup.
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import {
  createDbClient,
  feedbacksRepo,
  overridesRepo,
  scopeChangesRepo,
  type DbClient,
} from "@issue-pilot/db";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { seedDocumentVersion, World, type Person, type TenantFixture } from "../support/world.js";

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

const RULE = "Nunca registrar dados pessoais em logs";
const PATH = "/aprovacoes-pendentes";
const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Aprovações pendentes" });
const row = (page: Page, key: string) => page.getByRole("listitem").filter({ hasText: key });
const menuLink = (page: Page) =>
  page.getByRole("navigation", { name: "Menu principal" }).getByRole("link", {
    name: /Aprovações pendentes/,
  });

interface Seeded {
  tenant: TenantFixture;
  dev: Person;
  lead: Person;
  po: Person;
}

/**
 * Tenant com dois overrides pendentes (um por regra, em PAG-1; um por documento, em PAG-2) e uma mudança de
 * escopo pendente (PAG-3), gravados como a API os grava.
 */
async function seed(world: World): Promise<Seeded> {
  const tenant = await world.createTenant("Acme", { projects: ["Pagamentos"] });
  const projectId = tenant.projects.Pagamentos!;
  const dev = await world.addPerson(tenant, "ana", "developer");
  const lead = await world.addPerson(tenant, "lider", "tech_lead");
  const po = await world.addPerson(tenant, "po", "po");
  const rule = await world.call<{ currentVersionId: string }>("POST", "/rules", {
    token: tenant.people.admin!.token,
    body: {
      title: RULE,
      description: "Logs não podem conter dados pessoais.",
      category: "compliance",
      severity: "blocker",
      scopeType: "tenant",
      scopeId: null,
    },
  });
  expect(rule.status, JSON.stringify(rule.body)).toBe(201);
  const document = await seedDocumentVersion(db, tenant, "politica-lgpd.pdf");
  const [first, second, third] = await Promise.all([
    world.seedIssue(tenant, projectId, "PAG-1", "spec_review"),
    world.seedIssue(tenant, projectId, "PAG-2", "impl_review"),
    world.seedIssue(tenant, projectId, "PAG-3", "needs_info"),
  ]);
  await db.withTenant(tenant.id, async (tx) => {
    const feedback = (
      issueId: string,
      checkpoint: "plan" | "implementation",
      body: string,
      outcome: "rejected_conflict" | "scope_change",
    ) =>
      feedbacksRepo.insertFeedback(tx, {
        id: randomUUID(),
        tenantId: tenant.id,
        issueId,
        repositoryId: randomUUID(),
        checkpoint,
        source: "developer",
        authorUserId: dev.id!,
        body,
        outcome,
      });
    const byRule = await feedback(
      first,
      "plan",
      "logar o CPF do cliente para depurar",
      "rejected_conflict",
    );
    const byDocument = await feedback(
      second,
      "implementation",
      "enviar o CPF do cliente para o serviço de antifraude",
      "rejected_conflict",
    );
    const scope = await feedback(
      third,
      "plan",
      "não precisa mandar e-mail de confirmação",
      "scope_change",
    );
    const request = { tenantId: tenant.id, requestedBy: dev.id! };
    await overridesRepo.insertOverrides(tx, [
      {
        ...request,
        id: randomUUID(),
        feedbackId: byRule.id,
        ruleVersionId: rule.body.currentVersionId,
        documentVersionId: null,
        explanation: "O feedback pede para registrar o CPF nos logs, e a regra proíbe.",
        justification: "exigência do cliente, aprovada pelo jurídico",
      },
    ]);
    await overridesRepo.insertOverrides(tx, [
      {
        ...request,
        id: randomUUID(),
        feedbackId: byDocument.id,
        ruleVersionId: null,
        documentVersionId: document.versionId,
        explanation: "O feedback manda enviar o CPF a um serviço externo, e o documento proíbe.",
        justification: "o contrato com o antifraude já tem cláusula de tratamento de dados",
      },
    ]);
    await scopeChangesRepo.insertScopeChange(tx, {
      id: randomUUID(),
      tenantId: tenant.id,
      issueId: third,
      feedbackId: scope.id,
      affectedAcceptanceCriteria: ["AC-2"],
      explanation: "O feedback dispensa o e-mail de confirmação, que o critério exige.",
      returnState: "spec_review",
    });
  });
  return { tenant, dev, lead, po };
}

async function open(page: Page, tab?: "escopo") {
  await page.goto(tab ? `${PATH}?aba=${tab}` : PATH);
  await expect(heading(page)).toBeVisible();
}

/** Pasta das capturas para a conferência visual com o mockup (T32); sem a variável, não grava nada. */
const shots = process.env.APPROVALS_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/tela-${name}.png`, fullPage: true });
};

test("sem violações sérias de acessibilidade, nos temas claro e escuro", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant, lead } = await seed(world);
  await world.call("PATCH", "/tenant", {
    token: tenant.people.admin!.token,
    body: { scopeChangeApprover: "po_or_tech_lead" },
  });
  await world.signIn(page, lead);

  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);

    await open(page);
    await expect(row(page, "PAG-1")).toContainText(`${RULE} (v1)`);
    await expect(row(page, "PAG-2")).toContainText("politica-lgpd.pdf · versão 1");
    await expectNoSeriousViolations(page, `overrides (${scheme})`);
    await shot(page, `overrides-${scheme}`);

    await row(page, "PAG-1").getByRole("button", { name: "Negar override de PAG-1" }).click();
    const dialog = page.getByRole("dialog", { name: "Negar override?" });
    await dialog.getByRole("textbox", { name: "Nota (opcional)" }).fill("use mascaramento");
    // Fora do botão: o hover do botão primário fica abaixo do contraste mínimo.
    await page.mouse.move(0, 0);
    await expectNoSeriousViolations(page, `negar override (${scheme})`);
    await shot(page, `negar-${scheme}`);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await page.getByRole("tab", { name: "Mudanças de escopo (1)" }).click();
    await expect(row(page, "PAG-3")).toContainText("AC-2");
    await expectNoSeriousViolations(page, `mudanças de escopo (${scheme})`);
    await shot(page, `escopo-${scheme}`);
    await row(page, "PAG-3").getByRole("button", { name: "Aprovar mudança de PAG-3" }).click();
    await expect(page.getByRole("dialog", { name: "Aprovar mudança de escopo?" })).toBeVisible();
    await page.mouse.move(0, 0);
    await expectNoSeriousViolations(page, `aprovar mudança (${scheme})`);
    await page.keyboard.press("Escape");
  }
});

test("o selo do menu soma o que a pessoa decide e some quando não há nada pendente", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant, lead, po, dev } = await seed(world);

  // Tech Lead no padrão do tenant: só overrides.
  await world.signIn(page, lead);
  await page.goto("/");
  await expect(menuLink(page)).toHaveAccessibleName("Aprovações pendentes 2 aguardando");
  await menuLink(page).click();
  await expect(heading(page)).toBeVisible();
  await expect(page.getByRole("tab")).toHaveText(["Overrides (2)"]);
  // A aba que a pessoa não tem não abre pelo endereço.
  await open(page, "escopo");
  await expect(page.getByRole("tab", { name: "Overrides (2)" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // Decidido um pedido, a lista e o selo mudam.
  await row(page, "PAG-1").getByRole("button", { name: "Aprovar override de PAG-1" }).click();
  await page
    .getByRole("dialog", { name: "Aprovar override?" })
    .getByRole("button", { name: "Aprovar", exact: true })
    .click();
  await expect(page.getByRole("status").filter({ hasText: "Override aprovado." })).toBeVisible();
  await expect(row(page, "PAG-1")).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveText(["Overrides (1)"]);
  await expect(menuLink(page)).toHaveAccessibleName("Aprovações pendentes 1 aguardando");

  // PO: só mudanças de escopo.
  await world.signIn(page, po);
  await open(page);
  await expect(page.getByRole("tab")).toHaveText(["Mudanças de escopo (1)"]);
  await expect(menuLink(page)).toHaveAccessibleName("Aprovações pendentes 1 aguardando");
  await row(page, "PAG-3").getByRole("button", { name: "Manter escopo de PAG-3" }).click();
  const keep = page.getByRole("dialog", { name: "Manter o escopo?" });
  await keep.getByRole("textbox", { name: "Nota (opcional)" }).fill("o e-mail é exigência legal");
  await keep.getByRole("button", { name: "Manter escopo", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Escopo mantido." })).toBeVisible();
  await expect(page.getByText("Nenhuma mudança de escopo aguardando decisão.")).toBeVisible();
  await expect(menuLink(page)).toHaveAccessibleName("Aprovações pendentes");
  await page.mouse.move(0, 0);
  await expectNoSeriousViolations(page, "lista vazia");
  await shot(page, "vazio-light");

  // Tenant Admin decide overrides; Developer não tem o item e o endereço volta ao Início.
  await world.signIn(page, tenant.people.admin!);
  await open(page);
  await expect(page.getByRole("tab")).toHaveText(["Overrides (1)"]);
  await world.signIn(page, dev);
  await page.goto(PATH);
  await expect(page).toHaveURL(/\/$/);
  await expect(menuLink(page)).toHaveCount(0);
});

test("o erro da decisão aparece dentro do diálogo, que continua aberto", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant, lead } = await seed(world);
  await world.signIn(page, lead);
  await open(page);
  await row(page, "PAG-2").getByRole("button", { name: "Aprovar override de PAG-2" }).click();
  const dialog = page.getByRole("dialog", { name: "Aprovar override?" });
  await expect(dialog).toContainText("PAG-2 · politica-lgpd.pdf · versão 1");
  // Outra pessoa decide antes (o Admin, pela API).
  const pending = await world.call<{ data: Array<{ id: string; issueKey: string }> }>(
    "GET",
    "/overrides?status=requested",
    { token: tenant.people.admin!.token },
  );
  const target = pending.body.data.find((item) => item.issueKey === "PAG-2")!;
  const decided = await world.call("POST", `/overrides/${target.id}/decision`, {
    token: tenant.people.admin!.token,
    body: { decision: "denied" },
  });
  expect(decided.status, JSON.stringify(decided.body)).toBe(200);
  await dialog.getByRole("button", { name: "Aprovar", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Este pedido já foi decidido.");
  await page.mouse.move(0, 0);
  await expectNoSeriousViolations(page, "erro no diálogo");
  await shot(page, "erro-light");
});

test("em tela estreita a lista e o diálogo cabem, sem rolagem horizontal", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { lead } = await seed(world);
  await world.signIn(page, lead);
  await page.setViewportSize({ width: 420, height: 900 });
  await open(page);
  await expect(row(page, "PAG-1")).toBeVisible();
  const overflow = () =>
    page.evaluate(
      "document.documentElement.scrollWidth - document.documentElement.clientWidth",
    ) as Promise<number>;
  expect(await overflow()).toBe(0);
  await shot(page, "estreita");
  await row(page, "PAG-1").getByRole("button", { name: "Aprovar override de PAG-1" }).click();
  await expect(page.getByRole("dialog", { name: "Aprovar override?" })).toBeVisible();
  expect(await overflow()).toBe(0);
  await page.mouse.move(0, 0);
  await expectNoSeriousViolations(page, "largura estreita");
});
