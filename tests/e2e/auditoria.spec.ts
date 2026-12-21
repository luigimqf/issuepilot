// Feature 015 — tela Auditoria (/auditoria; mockup aprovado em design/telas/auditoria.html): o campo de busca do
// filtro "Tipo de evento", a acessibilidade da lista e do detalhe e a largura de celular. Os cenários de RF-025
// ficam em tests/acceptance/RF-025-auditoria.feature.
import AxeBuilder from "@axe-core/playwright";
import { createDbClient, identityRepo, type DbClient } from "@issue-pilot/db";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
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
  await page.mouse.move(0, 0);
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, `${label}: ${serious.map((v) => `${v.id}: ${v.help}`).join("; ")}`).toEqual([]);
}

/** Tenant novo: a trilha já tem a criação da empresa, os convites e os papéis atribuídos. */
async function setup(request: APIRequestContext) {
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  const auditor = await world.addPerson(tenant, "auditora", "auditor");
  return { world, tenant, auditor };
}

const heading = (page: Page) => page.getByRole("heading", { level: 1, name: "Auditoria" });
const typeFilter = (page: Page) => page.getByRole("combobox", { name: "Tipo de evento" });
const options = (page: Page) =>
  page.getByRole("listbox", { name: "Tipo de evento" }).getByRole("option");
const rows = (page: Page) =>
  page
    .getByRole("table")
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });

test("Tipo de evento: a busca reduz as opções, e a escolha filtra a lista", async ({
  page,
  request,
}) => {
  const { world, auditor } = await setup(request);
  await world.signIn(page, auditor);
  await page.goto("/auditoria");
  await expect(heading(page)).toBeVisible();

  // Ao focar, "Todos" e os 68 tipos, pelo rótulo, em ordem alfabética.
  await typeFilter(page).click();
  await expect(options(page)).toHaveCount(69);
  await expect(options(page).first()).toHaveText("Todos");
  await expect(options(page).nth(1)).toHaveText("Alteração detectada no Jira");

  // Sem maiúsculas nem acentos, em qualquer parte do rótulo.
  await typeFilter(page).fill("ATRIBUI");
  await expect(options(page)).toHaveText(["Papel atribuído"]);
  await typeFilter(page).fill("xyz");
  await expect(options(page)).toHaveCount(0);
  await expect(page.getByText("Nenhum tipo encontrado.")).toBeVisible();

  // Pelo teclado: seta e Enter escolhem sem enviar o formulário.
  await typeFilter(page).fill("papel");
  await expect(options(page)).toHaveText(["Papel atribuído", "Papel removido"]);
  await page.keyboard.press("ArrowDown");
  await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(typeFilter(page)).toHaveValue("Papel atribuído");
  await expect(typeFilter(page)).toHaveAttribute("aria-expanded", "false");
  await expect(page).not.toHaveURL(/tipo=/);

  await page.getByRole("button", { name: "Filtrar", exact: true }).click();
  await expect(page).toHaveURL(/tipo=role\.assigned/);
  await expect(rows(page).first()).toBeVisible();
  for (const row of await rows(page).all()) await expect(row).toContainText("Papel atribuído");
  // O filtro continua escolhido depois de recarregar pelo endereço.
  await expect(typeFilter(page)).toHaveValue("Papel atribuído");

  // Com um tipo escolhido, a lista abre com ele marcado: Enter em seguida mantém a escolha (não cai em "Todos").
  // Vale também com o mouse parado onde a lista abre: só o movimento do mouse marca a opção debaixo dele.
  await typeFilter(page).focus();
  const under = options(page).filter({ hasText: "Override pedido" });
  // A lista rola até a opção escolhida; a anterior a ela fica à vista.
  await expect(under).toBeInViewport({ ratio: 1 });
  const box = (await under.boundingBox())!;
  const pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.keyboard.press("Escape");
  await expect(under).toBeHidden();
  await typeFilter(page).blur();
  await page.mouse.move(pointer.x, pointer.y);
  await typeFilter(page).focus();
  // O navegador já percebeu a opção debaixo do mouse parado.
  await expect(page.locator('[role="option"]:hover')).toHaveText("Override pedido");
  await expect(typeFilter(page)).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("listbox", { name: "Tipo de evento" }).locator('[aria-selected="true"]'),
  ).toHaveText("Papel atribuído");
  await page.keyboard.press("Enter");
  await expect(typeFilter(page)).toHaveValue("Papel atribuído");
  // Quando o mouse se move, a opção debaixo dele fica marcada.
  await typeFilter(page).click();
  await under.hover();
  await expect(under).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await typeFilter(page).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/tipo=role\.assigned/);
  await expect(rows(page).first()).toBeVisible();

  // A chave da tarefa é lida em maiúsculas, e uma página absurda no endereço cai na última.
  await page.goto("/auditoria?tipo=role.assigned&pagina=99999999999999999999");
  await expect(heading(page)).toBeVisible();
  await expect(page).toHaveURL(/tipo=role\.assigned$/);
  await expect(rows(page).first()).toBeVisible();
  await page.goto("/auditoria?tarefa=pag-42");
  await expect(page.getByRole("textbox", { name: "Tarefa" })).toHaveValue("PAG-42");
  await page.goto("/auditoria?tipo=role.assigned");

  // Texto digitado sem escolher: ao sair do campo, volta o tipo escolhido.
  await typeFilter(page).fill("conv");
  await page.getByRole("textbox", { name: "Tarefa" }).click();
  await expect(typeFilter(page)).toHaveValue("Papel atribuído");

  // "Todos" tira o filtro.
  await typeFilter(page).click();
  await options(page).first().click();
  await expect(typeFilter(page)).toHaveValue("");
  await page.getByRole("button", { name: "Filtrar", exact: true }).click();
  await expect(page).not.toHaveURL(/tipo=/);

  await expect(page.getByRole("link", { name: "Limpar filtros" })).toHaveCount(0);
});

test("Pessoa ou agente: quem aparece na trilha e os agentes; a escolha filtra a lista", async ({
  page,
  request,
}) => {
  const { world, tenant, auditor } = await setup(request);
  await world.signIn(page, auditor);
  await page.goto("/auditoria");
  const actor = page.getByRole("combobox", { name: "Pessoa ou agente" });
  const admin = tenant.people.admin!;
  // O Auditor não lista usuários (`users.manage`): as pessoas vêm da própria trilha. Os grupos de um `select`
  // nativo não aparecem como `group` na árvore de acessibilidade do Chromium: vão pelo seletor.
  await expect(actor.locator('optgroup[label="Pessoas"] option')).toContainText([admin.name]);
  await expect(actor.locator('optgroup[label="Agentes"] option')).toHaveCount(8);
  await actor.selectOption({ label: admin.name });
  await page.getByRole("button", { name: "Filtrar", exact: true }).click();
  await expect(page).toHaveURL(/ator=[0-9a-f-]{36}/);
  await expect(rows(page).first()).toBeVisible();
  for (const row of await rows(page).all()) await expect(row).toContainText(admin.name);
  await expect(actor).toHaveValue(/[0-9a-f-]{36}/);
});

test("Ordem: o controle mostra a ordem em uso e inverte a lista; a pessoa desativada fica marcada", async ({
  page,
  request,
}) => {
  const { world, tenant, auditor } = await setup(request);
  const admin = tenant.people.admin!;
  await world.signIn(page, auditor);
  await page.goto("/auditoria");
  const when = () => rows(page).first().getByRole("cell").first().innerText();

  // Sem escolha: do mais novo para o mais antigo.
  const newestFirst = page.getByRole("link", { name: "Novo - antigo" });
  await expect(newestFirst).toBeVisible();
  await expect(page.getByText("Do mais novo para o mais antigo", { exact: true })).toBeVisible();
  const newest = await when();
  await newestFirst.click();
  await expect(page).toHaveURL(/ordem=asc/);
  const oldestFirst = page.getByRole("link", { name: "Antigo - novo" });
  await expect(oldestFirst).toBeVisible();
  await expect(page.getByText("Do mais antigo para o mais novo", { exact: true })).toBeVisible();
  const oldest = await when();
  expect(oldest <= newest).toBe(true);

  // A ordem escolhida continua quando o filtro muda.
  await page
    .getByRole("combobox", { name: "Pessoa ou agente" })
    .selectOption({ label: admin.name });
  await page.getByRole("button", { name: "Filtrar", exact: true }).click();
  await expect(page).toHaveURL(/ator=[0-9a-f-]{36}&ordem=asc/);
  await expectNoSeriousViolations(page, "ordem invertida");

  // De volta à padrão, a ordem sai do endereço.
  await oldestFirst.click();
  await expect(page).not.toHaveURL(/ordem=/);
  await expect(newestFirst).toBeVisible();

  // Pessoa desativada: continua no filtro, marcada, e os eventos dela continuam filtráveis.
  await db.withTenant(tenant.id, (tx) =>
    identityRepo.updateUser(tx, admin.id!, { status: "deactivated" }),
  );
  await page.reload();
  const actor = page.getByRole("combobox", { name: "Pessoa ou agente" });
  await expect(actor.locator('optgroup[label="Pessoas"] option').last()).toHaveText(
    `${admin.name} (desativado)`,
  );
  await expect(rows(page).first()).toContainText(admin.name);
});

test("detalhe: abre pelo link, mostra os dados do evento e fecha de volta na lista", async ({
  page,
  request,
}) => {
  const { world, auditor } = await setup(request);
  await world.signIn(page, auditor);
  await page.goto("/auditoria?tipo=role.assigned");
  await rows(page)
    .first()
    .getByRole("link", { name: /^Ver detalhes/ })
    .click();
  const detail = page.getByRole("dialog", { name: "Detalhe do evento" });
  await expect(detail).toBeVisible();
  await expect(page).toHaveURL(/evento=\d+/);
  await expect(detail.getByRole("heading", { name: "Dados do evento" })).toBeVisible();
  // A pessoa citada no payload aparece pelo nome, não pelo id.
  await expect(detail.getByText("Pessoa", { exact: true })).toBeVisible();
  await expect(detail.getByText("Papel", { exact: true })).toBeVisible();
  await detail.getByRole("link", { name: "Fechar", exact: true }).click();
  await expect(detail).toBeHidden();
  await expect(page).toHaveURL(/tipo=role\.assigned$/);

  // Evento que não existe: a lista abre sem o painel.
  await page.goto("/auditoria?evento=999999999999");
  await expect(heading(page)).toBeVisible();
  await expect(detail).toHaveCount(0);
});

test("acessibilidade da lista, do filtro aberto e do detalhe, nos temas claro e escuro", async ({
  page,
  request,
}) => {
  const { world, auditor } = await setup(request);
  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
    await world.signIn(page, auditor);

    await page.goto("/auditoria");
    await expect(rows(page).first()).toBeVisible();
    await expectNoSeriousViolations(page, `lista (${scheme})`);

    await typeFilter(page).fill("papel");
    await expect(options(page)).toHaveCount(2);
    await expectNoSeriousViolations(page, `filtro aberto (${scheme})`);
    await typeFilter(page).fill("xyz");
    await expect(page.getByText("Nenhum tipo encontrado.")).toBeVisible();
    await expectNoSeriousViolations(page, `filtro sem opção (${scheme})`);

    await page.goto("/auditoria?de=2020-01-01&ate=2020-01-31");
    await expect(
      page.getByText("Nenhum evento encontrado para os filtros escolhidos."),
    ).toBeVisible();
    await expectNoSeriousViolations(page, `vazio (${scheme})`);

    await page.goto("/auditoria?tipo=role.assigned");
    await rows(page)
      .first()
      .getByRole("link", { name: /^Ver detalhes/ })
      .click();
    await expect(page.getByRole("dialog", { name: "Detalhe do evento" })).toBeVisible();
    await expectNoSeriousViolations(page, `detalhe (${scheme})`);
  }
});

test("em largura de celular a tela não ganha rolagem horizontal", async ({ page, request }) => {
  const { world, auditor } = await setup(request);
  await page.setViewportSize({ width: 375, height: 760 });
  const fits = () =>
    page.evaluate(
      "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1",
    );
  await world.signIn(page, auditor);
  await page.goto("/auditoria");
  await expect(rows(page).first()).toBeVisible();
  expect(await fits(), "lista").toBe(true);
  await rows(page)
    .first()
    .getByRole("link", { name: /^Ver detalhes/ })
    .click();
  await expect(page.getByRole("dialog", { name: "Detalhe do evento" })).toBeVisible();
  expect(await fits(), "detalhe").toBe(true);
});
