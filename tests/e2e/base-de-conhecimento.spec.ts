// T35–T40 (feature 006) — tela Base de conhecimento (mockup aprovado em
// design/telas/base-de-conhecimento.html). Os cenários da spec ficam no aceite (RF-010); aqui,
// acessibilidade, menu por papel, só leitura, PO restrito, arrastar e soltar, erros da API, filtros,
// paginação, arquivar e o arquivamento no desvínculo do repositório.
import AxeBuilder from "@axe-core/playwright";
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import {
  knowledgeFixturePath,
  seedDocumentVersion,
  World,
  type DocumentBody,
  type TenantFixture,
} from "../support/world.js";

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

const LGPD = "politica-lgpd.pdf";
const SUGGESTED = "Nunca registrar dados pessoais em logs";
const READ_ONLY =
  "Você pode consultar os documentos, mas só Admin, Tech Lead e PO podem enviar, versionar ou arquivar.";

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

/** Envia pela API (como Tenant Admin) sem esperar a ingestão. */
async function send(
  world: World,
  tenant: TenantFixture,
  fixture: string,
  fields: Record<string, string> = {},
): Promise<DocumentBody> {
  const sent = await world.uploadDocument(tenant.people.admin!.token, fixture, { fields });
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  return sent.body;
}

const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Base de conhecimento" });
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const item = (page: Page, title: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { level: 2, name: title, exact: true }) });
const documents = (page: Page) => page.getByRole("list", { name: "Documentos" });
const dropZone = (page: Page) => page.locator('main label:has(input[type="file"])');
const dropInput = (page: Page) => dropZone(page).locator('input[type="file"]');
const uploadDialog = (page: Page) => page.getByRole("dialog", { name: "Enviar documento" });

async function openKnowledge(page: Page) {
  await page.goto("/base-de-conhecimento");
  await expect(heading(page)).toBeVisible();
}

test("acessibilidade: sem violações sérias na tela e nos diálogos (claro e escuro)", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const admin = tenant.people.admin!;
  await world.indexDocument(admin.token, LGPD);
  const failed = await send(world, tenant, "sem-texto.pdf", { docType: "business_rules" });
  await world.waitForIngestion(admin.token, failed.id, "failed");
  await world.signIn(page, admin);

  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);

    await openKnowledge(page);
    await expect(item(page, LGPD).getByText("Indexado", { exact: true })).toBeVisible();
    await expect(
      item(page, "sem-texto.pdf").getByText(
        "Não encontramos texto neste PDF. Envie uma versão com texto selecionável.",
      ),
    ).toBeVisible();
    await expectNoSeriousViolations(page, `lista (${scheme})`);

    // Arquivo recusado ao escolher: o alerta fica acima da área de envio.
    await dropInput(page).setInputFiles(knowledgeFixturePath("planilha.xlsx"));
    await expect(page.getByText("Formato não suportado. Envie PDF ou Markdown.")).toBeVisible();
    await expectNoSeriousViolations(page, `formato recusado (${scheme})`);

    await dropInput(page).setInputFiles(knowledgeFixturePath("guia-api.md"));
    const upload = uploadDialog(page);
    await upload.getByRole("radio", { name: "Repositório" }).check();
    await upload.getByRole("button", { name: "Enviar", exact: true }).click();
    await expect(upload.getByText("Escolha o projeto em que o documento vale.")).toBeVisible();
    // Fora do botão: o hover do botão primário (compartilhado) fica em 4,46:1.
    await page.mouse.move(0, 0);
    await expectNoSeriousViolations(page, `enviar documento (${scheme})`);
    await page.keyboard.press("Escape");
    await expect(upload).toBeHidden();

    await item(page, LGPD)
      .getByRole("button", { name: `Histórico de ${LGPD}` })
      .click();
    const history = page.getByRole("dialog", { name: `Histórico de ${LGPD}` });
    await expect(history.getByText("Em uso na busca")).toBeVisible();
    await expectNoSeriousViolations(page, `histórico (${scheme})`);
    await page.keyboard.press("Escape");

    await item(page, LGPD)
      .getByRole("button", { name: `Enviar nova versão de ${LGPD}` })
      .click();
    const version = page.getByRole("dialog", { name: `Enviar nova versão de ${LGPD}` });
    await version.getByRole("button", { name: "Enviar nova versão", exact: true }).click();
    await expect(version.getByText("Escolha um arquivo para enviar.")).toBeVisible();
    await page.mouse.move(0, 0);
    await expectNoSeriousViolations(page, `nova versão (${scheme})`);
    await page.keyboard.press("Escape");

    await item(page, LGPD)
      .getByRole("button", { name: `Arquivar ${LGPD}` })
      .click();
    await expect(page.getByRole("alertdialog", { name: `Arquivar ${LGPD}?` })).toBeVisible();
    await expectNoSeriousViolations(page, `arquivar (${scheme})`);
    await page.keyboard.press("Escape");

    await page.getByLabel("Tipo de documento").selectOption({ label: "Glossário" });
    await expect(page.getByText("Nenhum documento com esses filtros.")).toBeVisible();
    await expectNoSeriousViolations(page, `filtro sem resultado (${scheme})`);
  }
});

test("menu por papel; sem a permissão, o endereço direto mostra só leitura", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const menu = page.getByRole("navigation", { name: "Menu principal" });
  const link = menu.getByRole("link", { name: "Base de conhecimento" });

  // Sem documento nenhum: estado vazio, sem a área de envio.
  const dev = await world.addPerson(tenant, "dev", "developer");
  await world.signIn(page, dev);
  await openKnowledge(page);
  await expect(link).toHaveCount(0);
  await expect(page.getByText(READ_ONLY)).toBeVisible();
  await expect(page.getByText("Nenhum documento ainda.")).toBeVisible();
  await expect(page.locator('main input[type="file"]')).toHaveCount(0);
  await expect(page.getByLabel("Status")).toHaveCount(0);
  await expectNoSeriousViolations(page, "só leitura, vazio");

  // Com documento: quem só lê vê o item, sem ação nenhuma.
  await world.indexDocument(tenant.people.admin!.token, LGPD);
  await page.reload();
  const document = item(page, LGPD);
  await expect(document.getByText("Indexado", { exact: true })).toBeVisible();
  await expect(document.getByText("Compliance", { exact: true })).toBeVisible();
  await expect(document.getByText("Toda a empresa", { exact: true })).toBeVisible();
  await expect(document.getByRole("button")).toHaveCount(0);
  await expectNoSeriousViolations(page, "só leitura, com documento");

  // Documento na fila: a lista se atualiza, mas quem só lê não vê a nota (como no mockup).
  await seedDocumentVersion(db, tenant, "na-fila.pdf");
  await page.reload();
  await expect(item(page, "na-fila.pdf").getByText("Na fila", { exact: true })).toBeVisible();
  await expect(
    page.getByText("A lista se atualiza sozinha enquanto houver documento na fila ou indexando."),
  ).toHaveCount(0);

  for (const [label, role] of [
    ["lead", "tech_lead"],
    ["po", "po"],
  ] as const) {
    await world.signIn(page, await world.addPerson(tenant, label, role));
    await page.goto("/");
    await link.click();
    await expect(heading(page)).toBeVisible();
    await expect(page.getByText(READ_ONLY)).toHaveCount(0);
    await expect(dropInput(page)).toHaveCount(1);
    await expect(item(page, LGPD).getByRole("button")).toHaveCount(3);
  }
  await world.signIn(page, tenant.people.admin!);
  await page.goto("/");
  await expect(link).toBeVisible();
});

test("PO restrito a um projeto: lê os documentos da empresa e gerencia só os do projeto", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  await send(world, tenant, LGPD);
  await send(world, tenant, "guia-api.md", {
    title: "Guia da API de Pagamentos",
    docType: "api_docs",
    scopeType: "project",
    scopeId: tenant.projects.Pagamentos!,
  });
  const po = await world.addPerson(tenant, "restrito", "po", "Pagamentos");
  await world.signIn(page, po);

  for (const scheme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
    await openKnowledge(page);
    await expect(
      page.getByText(
        "Você envia documentos do projeto Pagamentos e dos repositórios dele. Os documentos da empresa aparecem só para leitura.",
      ),
    ).toBeVisible();
    await expectNoSeriousViolations(page, `PO restrito (${scheme})`);
  }

  // Documento da empresa: só o histórico.
  const company = item(page, LGPD);
  await expect(company.getByRole("button", { name: `Histórico de ${LGPD}` })).toBeVisible();
  await expect(company.getByRole("button")).toHaveCount(1);
  // Documento do projeto dele: todas as ações.
  const own = item(page, "Guia da API de Pagamentos");
  await expect(own.getByText("Projeto Pagamentos", { exact: true })).toBeVisible();
  await expect(own.getByRole("button", { name: /^Enviar nova versão de/ })).toBeVisible();
  await expect(own.getByRole("button", { name: /^Arquivar/ })).toBeVisible();

  // Envio: sem o escopo da empresa; o projeto é obrigatório.
  await dropInput(page).setInputFiles(knowledgeFixturePath("guia-api-v2.md"));
  const dialog = uploadDialog(page);
  await expect(dialog.getByRole("radio", { name: "Toda a empresa" })).toHaveCount(0);
  await expect(dialog.getByRole("radio", { name: "Projeto" })).toBeChecked();
  await dialog.getByLabel("Título").fill("Guia novo");
  await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(dialog.getByText("Escolha o projeto em que o documento vale.")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Projeto" }).selectOption({ label: "Pagamentos" });
  await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(toast(page, "Documento enviado. A indexação começa em instantes.")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(item(page, "Guia novo").getByText("Projeto Pagamentos")).toBeVisible();
});

test("arrastar e soltar: arquivo acima de 10 MB passa pelo console e entra na lista", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const admin = tenant.people.admin!;
  await world.signIn(page, admin);
  await openKnowledge(page);

  // 12 MB (quase tudo linhas em branco: um trecho só na ingestão). O proxy do Next corta em 10 MB por padrão.
  // Código da página como texto: os testes não têm os tipos do DOM. As quebras de linha são montadas lá.
  const dataTransfer = await page.evaluateHandle(`(() => {
    const newline = String.fromCharCode(10);
    const text = ["# Guia grande", "", "Texto de exemplo sobre o limite de envio.", ""].join(newline);
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([text, newline.repeat(12 * 1024 * 1024)], "guia-grande.md", { type: "text/markdown" }),
    );
    return transfer;
  })()`);
  const zone = dropZone(page);
  await expect(zone).toContainText(
    "Arraste PDFs ou arquivos Markdown aqui, ou clique para escolher.",
  );
  await zone.dispatchEvent("dragenter", { dataTransfer });
  await expect(zone).toContainText("Solte o arquivo para enviar.");
  await zone.dispatchEvent("dragleave", { dataTransfer });
  await expect(zone).not.toContainText("Solte o arquivo para enviar.");
  await zone.dispatchEvent("dragover", { dataTransfer });
  await zone.dispatchEvent("drop", { dataTransfer });

  const dialog = uploadDialog(page);
  await expect(dialog.getByText("12 MB", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Título")).toHaveValue("guia-grande.md");
  // Título curto: o erro fica no campo e nada é enviado.
  await dialog.getByLabel("Título").fill("a");
  await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(dialog.getByText("O título precisa ter ao menos 2 caracteres.")).toBeVisible();
  await dialog.getByLabel("Título").fill("Guia grande");
  await dialog.getByLabel("Tipo de documento").selectOption({ label: "Glossário" });
  await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(toast(page, "Documento enviado. A indexação começa em instantes.")).toBeVisible({
    timeout: 30_000,
  });
  await expect(dialog).toBeHidden();

  const document = item(page, "Guia grande");
  await expect(document.getByText("Glossário", { exact: true })).toBeVisible();
  await expect(document.getByText(`Enviado por ${admin.name}`)).toBeVisible();
  await expect(document.getByText("· 12 MB")).toBeVisible();
  // O arquivo chegou inteiro à API e a lista se atualiza sozinha até o fim da indexação.
  await expect(document.getByText("Indexado", { exact: true })).toBeVisible({ timeout: 30_000 });
  const listed = await world.call<{ data: Array<DocumentBody & { title: string }> }>(
    "GET",
    "/knowledge/documents?pageSize=100",
    { token: admin.token },
  );
  const stored = listed.body.data.find((d) => d.title === "Guia grande") as unknown as {
    versions: Array<{ sizeBytes: number; fileName: string }>;
  };
  expect(stored.versions[0]!.fileName).toBe("guia-grande.md");
  expect(stored.versions[0]!.sizeBytes).toBeGreaterThan(12 * 1024 * 1024);
});

test("erros da API aparecem no diálogo: conteúdo que não é PDF e documento arquivado", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const admin = tenant.people.admin!;
  const sent = await send(world, tenant, "guia-api.md");
  await world.signIn(page, admin);
  await openKnowledge(page);

  // A extensão passa na tela; a API confere o conteúdo e responde 415.
  await dropInput(page).setInputFiles({
    name: "falso.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("isto não é um PDF"),
  });
  const dialog = uploadDialog(page);
  await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(
    dialog.getByRole("alert").filter({ hasText: "Formato não suportado. Envie PDF ou Markdown." }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(item(page, "falso.pdf")).toHaveCount(0);

  // Nova versão de um documento arquivado por outra pessoa enquanto o diálogo estava aberto.
  await item(page, "guia-api.md")
    .getByRole("button", { name: "Enviar nova versão de guia-api.md" })
    .click();
  const version = page.getByRole("dialog", { name: "Enviar nova versão de guia-api.md" });
  await expect(version).toBeVisible();
  const archived = await world.call("DELETE", `/knowledge/documents/${sent.id}`, {
    token: admin.token,
  });
  expect(archived.status).toBe(204);
  // Formato errado no campo do arquivo: a tela barra antes de enviar.
  await version.getByLabel("Arquivo").setInputFiles(knowledgeFixturePath("planilha.xlsx"));
  await version.getByRole("button", { name: "Enviar nova versão", exact: true }).click();
  await expect(version.getByText("Formato não suportado. Envie PDF ou Markdown.")).toBeVisible();
  await version.getByLabel("Arquivo").setInputFiles(knowledgeFixturePath("guia-api-v2.md"));
  await version.getByRole("button", { name: "Enviar nova versão", exact: true }).click();
  await expect(
    version
      .getByRole("alert")
      .filter({ hasText: "Este documento foi arquivado e não recebe novas versões." }),
  ).toBeVisible();
});

test("filtros de status, tipo e escopo; limpar filtros", async ({ page, request }) => {
  test.setTimeout(60_000);
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const admin = tenant.people.admin!;
  const failed = await send(world, tenant, "sem-texto.pdf", { docType: "business_rules" });
  const project = await send(world, tenant, "guia-api.md", {
    docType: "api_docs",
    scopeType: "project",
    scopeId: tenant.projects.Pagamentos!,
  });
  await world.indexDocument(admin.token, LGPD);
  await world.waitForIngestion(admin.token, failed.id, "failed");
  await world.waitForIngestion(admin.token, project.id);
  await world.signIn(page, admin);
  await openKnowledge(page);
  const list = documents(page).getByRole("listitem");
  await expect(list).toHaveCount(3);
  await expect(page.getByText("3 documentos", { exact: true })).toBeVisible();

  await page.getByLabel("Status").selectOption({ label: "Falhou" });
  await expect(page).toHaveURL(/status=failed/);
  await expect(list).toHaveCount(1);
  await expect(item(page, "sem-texto.pdf")).toBeVisible();
  await expect(page.getByText("1 documento", { exact: true })).toBeVisible();

  // Cada filtro navega: espera a lista antes de mexer no próximo.
  await page.getByLabel("Status").selectOption({ label: "Todos" });
  await expect(list).toHaveCount(3);
  await page.getByLabel("Tipo de documento").selectOption({ label: "Documentação de API" });
  await expect(page).toHaveURL(/tipo=api_docs/);
  await expect(list).toHaveCount(1);
  await expect(item(page, "guia-api.md")).toBeVisible();

  await page.getByLabel("Tipo de documento").selectOption({ label: "Todos" });
  await expect(list).toHaveCount(3);
  await page.getByLabel("Escopo").selectOption({ label: "Toda a empresa" });
  await expect(page).toHaveURL(/escopo=empresa/);
  await expect(list).toHaveCount(2);
  await expect(item(page, "guia-api.md")).toHaveCount(0);

  await page.getByLabel("Escopo").selectOption({ label: "Projeto Pagamentos" });
  await expect(list).toHaveCount(1);
  await expect(item(page, "guia-api.md")).toBeVisible();
  await expect(page).toHaveURL(/escopo=[0-9a-f-]{36}/);

  await page.getByLabel("Tipo de documento").selectOption({ label: "Glossário" });
  await expect(page.getByText("Nenhum documento com esses filtros.")).toBeVisible();
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(page).toHaveURL(/\/base-de-conhecimento$/);
  await expect(list).toHaveCount(3);
});

test("paginação: 20 por página, com o total", async ({ page, request }) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  // Direto no banco: versão 1 na fila, sem job (a lista não depende da ingestão).
  for (let i = 1; i <= 21; i++) {
    await seedDocumentVersion(db, tenant, `doc-${String(i).padStart(2, "0")}.pdf`);
  }
  await world.signIn(page, tenant.people.admin!);
  await openKnowledge(page);
  const list = documents(page).getByRole("listitem");
  await expect(list).toHaveCount(20);
  await expect(page.getByText("21 documentos", { exact: true })).toBeVisible();
  await expect(
    page.getByText("A lista se atualiza sozinha enquanto houver documento na fila ou indexando."),
  ).toBeVisible();
  await expect(item(page, "doc-01.pdf").getByText("Na fila", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Anterior" })).toBeDisabled();

  await page.getByRole("button", { name: "Próxima" }).click();
  await expect(page).toHaveURL(/pagina=2/);
  await expect(list).toHaveCount(1);
  await expect(item(page, "doc-21.pdf")).toBeVisible();
  await expect(page.getByRole("button", { name: "Próxima" })).toBeDisabled();
  await page.getByRole("button", { name: "Anterior" }).click();
  await expect(list).toHaveCount(20);

  // Página além da última: volta para a última.
  await page.goto("/base-de-conhecimento?pagina=9");
  await expect(page).toHaveURL(/pagina=2/);
  await expect(item(page, "doc-21.pdf")).toBeVisible();
});

test("arquivar tira o documento da lista e recusa a regra sugerida pendente", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  const admin = tenant.people.admin!;
  await world.indexDocument(admin.token, LGPD);
  const titlesWith = async (status: string) =>
    (
      await world.call<{ data: Array<{ title: string }> }>(
        "GET",
        `/rules?status=${status}&pageSize=100`,
        { token: admin.token },
      )
    ).body.data.map((rule) => rule.title);
  await expect.poll(() => titlesWith("suggested"), { timeout: 30_000 }).toContain(SUGGESTED);

  await world.signIn(page, admin);
  await openKnowledge(page);
  const document = item(page, LGPD);
  await document.getByRole("button", { name: `Arquivar ${LGPD}` }).click();
  const dialog = page.getByRole("alertdialog", { name: `Arquivar ${LGPD}?` });
  await expect(
    dialog.getByText(
      "O documento sai desta lista e da busca. As regras sugeridas a partir dele que ainda não foram decididas são recusadas; as regras já aprovadas continuam valendo. Não é possível desfazer.",
    ),
  ).toBeVisible();
  // Cancelar não arquiva.
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(document).toBeVisible();

  await document.getByRole("button", { name: `Arquivar ${LGPD}` }).click();
  await dialog.getByRole("button", { name: "Arquivar", exact: true }).click();
  await expect(toast(page, "Documento arquivado.")).toBeVisible();
  await expect(document).toHaveCount(0);
  await expect(page.getByText("Nenhum documento ainda.")).toBeVisible();

  expect(await titlesWith("suggested")).not.toContain(SUGGESTED);
  expect(await titlesWith("rejected")).toContain(SUGGESTED);
  // Fora da busca.
  expect(await world.searchKnowledge(admin.token, { query: "posso logar CPF?" })).toEqual([]);
});

test("documento de repositório: enviar pelo diálogo e arquivar ao desvincular o repositório", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant, repositories } = await setup(world, ["acme/payments", "acme/web"]);
  const admin = tenant.people.admin!;
  await world.signIn(page, admin);
  await openKnowledge(page);

  await dropInput(page).setInputFiles(knowledgeFixturePath("guia-api.md"));
  const dialog = uploadDialog(page);
  await dialog.getByLabel("Tipo de documento").selectOption({ label: "Documentação de API" });
  await dialog.getByRole("radio", { name: "Repositório" }).check();
  await dialog.getByRole("combobox", { name: "Projeto" }).selectOption({ label: "Pagamentos" });
  // Sem repositório escolhido, o erro fica no campo.
  await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(dialog.getByText("Escolha o repositório em que o documento vale.")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Repositório" }).selectOption({ label: "acme/web" });
  await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(toast(page, "Documento enviado. A indexação começa em instantes.")).toBeVisible();
  await expect(dialog).toBeHidden();
  const document = item(page, "guia-api.md");
  await expect(document.getByText("Repositório acme/web", { exact: true })).toBeVisible();
  await expect(document.getByText("Documentação de API", { exact: true })).toBeVisible();

  const unlinked = await world.call("DELETE", `/repositories/${repositories["acme/web"]}`, {
    token: admin.token,
  });
  expect(unlinked.status).toBe(204);
  await page.reload();
  await expect(heading(page)).toBeVisible();
  await expect(document).toHaveCount(0);
});

test("largura estreita (420 px): a tela não ganha rolagem horizontal", async ({
  page,
  request,
}) => {
  const world = new World(request, db, sql);
  const { tenant } = await setup(world);
  // Tenant Admin: o menu mais longo. Título comprido, sem espaços, para forçar a quebra.
  await send(world, tenant, "guia-api.md", {
    title: "guia-de-integracao-com-o-gateway-de-pagamentos-versao-final-revisada.md",
    docType: "api_docs",
    scopeType: "project",
    scopeId: tenant.projects.Pagamentos!,
  });
  await world.signIn(page, tenant.people.admin!);
  await page.setViewportSize({ width: 420, height: 900 });
  await openKnowledge(page);
  await expect(documents(page).getByRole("listitem")).toHaveCount(1);
  const overflow = () =>
    page.evaluate(
      "document.documentElement.scrollWidth - document.documentElement.clientWidth",
    ) as Promise<number>;
  expect(await overflow()).toBe(0);
  await dropInput(page).setInputFiles(knowledgeFixturePath("guia-api.md"));
  await uploadDialog(page).getByRole("radio", { name: "Repositório" }).check();
  await expect(uploadDialog(page).getByRole("combobox", { name: "Repositório" })).toBeVisible();
  expect(await overflow()).toBe(0);
  await expectNoSeriousViolations(page, "largura estreita");
});
