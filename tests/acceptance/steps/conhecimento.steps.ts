// Steps de RF-010 (base de conhecimento), feature 006.
// Os cenários que não declaram papel rodam como PO. A ingestão é feita pelo worker do e2e, com o storage
// em arquivo, os embeddings fake e o sugeridor de regras fake.
import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  KNOWLEDGE_DOC_TYPE_LABELS,
  KNOWLEDGE_MAX_FILE_BYTES,
  type KnowledgeDocType,
} from "@issue-pilot/contracts";
import { repositoriesRepo } from "@issue-pilot/db";
import { Given, Then, When, type World } from "./fixtures.js";
import {
  knowledgeFixturePath,
  type DocumentBody,
  type SearchHitBody,
} from "../../support/world.js";

const adminToken = (world: World) => world.meTenant!.people.admin!.token;

/** Assunto do documento de exemplo "politica-lgpd.pdf", usado nas buscas. */
const LGPD_QUERY = "posso logar CPF?";

async function ensureProject(world: World, name: string): Promise<string> {
  const tenant = world.meTenant!;
  if (tenant.projects[name]) return tenant.projects[name];
  const created = await world.call<{ id: string }>("POST", "/projects", {
    token: adminToken(world),
    body: { name },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  tenant.projects[name] = created.body.id;
  return created.body.id;
}

/** Repositório vinculado ao projeto (direto no banco: o vínculo pelo GitHub é da feature 003). */
async function ensureRepository(world: World, project: string, fullName: string): Promise<string> {
  const repositories = (world.data.repositories ??= {}) as Record<string, string>;
  if (repositories[fullName]) return repositories[fullName];
  const tenant = world.meTenant!;
  const projectId = await ensureProject(world, project);
  const id = randomUUID();
  await world.db.withTenant(tenant.id, (tx) =>
    repositoriesRepo.insertRepository(tx, {
      id,
      tenantId: tenant.id,
      projectId,
      provider: "github",
      externalId: randomUUID(),
      fullName,
      defaultBranch: "main",
    }),
  );
  repositories[fullName] = id;
  return id;
}

const currentDocument = (world: World) => world.data.document as DocumentBody;

// ── Tela ──
/** Pessoa que age na tela: a do cenário ou, sem ela, um PO. */
async function actor(world: World, page: Page) {
  if (!world.me) {
    world.me = await world.addPerson(world.meTenant!, "po", "po");
    await world.signIn(page, world.me);
  }
  return world.me;
}

async function openKnowledge(page: Page) {
  await page.goto("/base-de-conhecimento");
  await expect(page.getByRole("heading", { level: 1, name: "Base de conhecimento" })).toBeVisible();
}

const documentItem = (page: Page, title: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { level: 2, name: title, exact: true }) });
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
/** O campo de arquivo da área de arrastar e soltar. */
const dropInput = (page: Page) => page.locator('main label input[type="file"]');

const SCOPE_RADIOS: Record<string, string> = { tenant: "Toda a empresa" };

/** Escolhe o arquivo de exemplo na área de envio e confirma o diálogo "Enviar documento". */
async function uploadViaScreen(page: Page, file: string, docType: string, scope: string) {
  await openKnowledge(page);
  await dropInput(page).setInputFiles(knowledgeFixturePath(file));
  const dialog = page.getByRole("dialog", { name: "Enviar documento" });
  await expect(dialog).toBeVisible();
  // O título nasce com o nome do arquivo.
  await expect(dialog.getByLabel("Título")).toHaveValue(file);
  await dialog
    .getByLabel("Tipo de documento")
    .selectOption({ label: KNOWLEDGE_DOC_TYPE_LABELS[docType as KnowledgeDocType] });
  await dialog.getByRole("radio", { name: SCOPE_RADIOS[scope]!, exact: true }).check();
  await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(toast(page, "Documento enviado. A indexação começa em instantes.")).toBeVisible();
  await expect(dialog).toBeHidden();
}

/** O documento do tenant com este título, pela API (os ids não aparecem na tela). */
async function documentByTitle(world: World, title: string): Promise<DocumentBody> {
  const res = await world.call<{ data: DocumentBody[] }>(
    "GET",
    "/knowledge/documents?pageSize=100",
    { token: adminToken(world) },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const found = res.body.data.find((document) => document.title === title);
  expect(found, `documento "${title}" na lista da API`).toBeTruthy();
  return found!;
}

const statusTag = (item: Locator, ...labels: string[]) =>
  item.getByText(new RegExp(`^(${labels.join("|")})$`));
const currentHits = (world: World) => world.data.hits as SearchHitBody[];

// ── Upload e indexação ──
When(
  /^envio "([^"]*)" \(tipo "([^"]*)", escopo "([^"]*)"\)$/,
  async ({ world, page }, file: string, docType: string, scope: string) => {
    await actor(world, page);
    await uploadViaScreen(page, file, docType, scope);
    world.data.documentTitle = file;
  },
);
Then(
  "vejo o documento com status {string} ou {string}",
  async ({ world, page }, first: string, second: string) => {
    const item = documentItem(page, world.data.documentTitle as string);
    await expect(statusTag(item, first, second)).toBeVisible();
    await expect(item.getByText("v1", { exact: true })).toBeVisible();
  },
);
Then("ao terminar, o status muda para {string}", async ({ world, page }, status: string) => {
  const title = world.data.documentTitle as string;
  // Sem recarregar: a lista se atualiza sozinha enquanto houver documento na fila ou indexando.
  await expect(statusTag(documentItem(page, title), status)).toBeVisible({ timeout: 30_000 });
  const document = await documentByTitle(world, title);
  expect(document).toMatchObject({ currentVersion: 1, indexedVersion: 1 });
  world.data.document = document;
  // O passo "um evento ... é gravado" (usuarios.steps.ts) confere o evento deste documento.
  world.data.expectedEvent = {
    payload: expect.objectContaining({ documentId: document.id, version: 1 }),
  };
});

// ── Busca ──
Given(/^"([^"]*)" v(\d+) indexado$/, async ({ world }, file: string, version: string) => {
  const document = await world.indexDocument(adminToken(world), file, {
    fields: file.endsWith(".md") ? { docType: "api_docs" } : {},
  });
  expect(document.indexedVersion).toBe(Number(version));
  world.data.document = document;
});

When(
  "busco {string} para o repositório {string}",
  async ({ world }, query: string, fullName: string) => {
    const repositoryId = await ensureRepository(world, "Pagamentos", fullName);
    // A busca é a ferramenta do dev (MCP `search_knowledge`): roda como Developer.
    const developer = await world.addPerson(world.meTenant!, "dev", "developer");
    world.data.hits = await world.searchKnowledge(developer.token, { query, repositoryId });
  },
);

Then("recebo trechos com a citação {string}", async ({ world }, citation: string) => {
  const [title, version] = citation.split(" · versão ");
  const hits = currentHits(world);
  expect(hits.length).toBeGreaterThan(0);
  expect(hits[0]!.citation).toMatchObject({
    kind: "document",
    id: currentDocument(world).id,
    title,
    version,
  });
  expect(hits[0]!.content).not.toBe("");
});

// ── Isolamento ──
Given("um documento indexado em {string}", async ({ world }, tenantName: string) => {
  const other = await world.createTenant(tenantName);
  world.data.document = await world.indexDocument(other.people.admin!.token, "politica-lgpd.pdf");
  // O documento responde à busca dentro do próprio tenant.
  const own = await world.searchKnowledge(other.people.admin!.token, { query: LGPD_QUERY });
  expect(own.map((hit) => hit.citation.id)).toContain(currentDocument(world).id);
});

When("um usuário de {string} busca pelo mesmo assunto", async ({ world }, tenantName: string) => {
  const tenant = world.tenants[tenantName]!;
  world.data.hits = await world.searchKnowledge(tenant.people.admin!.token, { query: LGPD_QUERY });
});

Then("nenhum trecho de {string} é retornado", async ({ world }, _tenantName: string) => {
  const hits = currentHits(world);
  expect(hits.map((hit) => hit.citation.id)).not.toContain(currentDocument(world).id);
  expect(hits).toEqual([]);
});

// ── Escopo de projeto ──
Given("um documento com escopo no projeto {string}", async ({ world }, project: string) => {
  const projectId = await ensureProject(world, project);
  world.data.document = await world.indexDocument(adminToken(world), "politica-lgpd.pdf", {
    fields: { scopeType: "project", scopeId: projectId },
  });
  // Para um repositório do próprio projeto, o documento aparece.
  const repositoryId = await ensureRepository(world, project, `acme/${project.toLowerCase()}`);
  const own = await world.searchKnowledge(adminToken(world), { query: LGPD_QUERY, repositoryId });
  expect(own.map((hit) => hit.citation.id)).toContain(currentDocument(world).id);
});

When("busco para um repositório do projeto {string}", async ({ world }, project: string) => {
  const repositoryId = await ensureRepository(world, project, "acme/payments");
  world.data.hits = await world.searchKnowledge(adminToken(world), {
    query: LGPD_QUERY,
    repositoryId,
  });
});

Then("esse documento não aparece", async ({ world }) => {
  expect(currentHits(world).map((hit) => hit.citation.id)).not.toContain(currentDocument(world).id);
});

// ── Nova versão ──
When("envio a versão 2 e ela é indexada", async ({ world, page }) => {
  const { id, title } = currentDocument(world);
  await actor(world, page);
  await openKnowledge(page);
  const item = documentItem(page, title);
  await item.getByRole("button", { name: `Enviar nova versão de ${title}` }).click();
  const dialog = page.getByRole("dialog", { name: `Enviar nova versão de ${title}` });
  await dialog.getByLabel("Arquivo").setInputFiles(knowledgeFixturePath("guia-api-v2.md"));
  await dialog.getByRole("button", { name: "Enviar nova versão", exact: true }).click();
  await expect(toast(page, "Nova versão enviada.")).toBeVisible();
  await expect(dialog).toBeHidden();
  // Enquanto a versão 2 não é indexada, a tela avisa que a 1 segue na busca.
  await expect(item.getByText("v2", { exact: true })).toBeVisible();
  const updated = await world.waitForIngestion(adminToken(world), id);
  expect(updated).toMatchObject({ currentVersion: 2, indexedVersion: 2 });
  await expect(statusTag(item, "Indexado")).toBeVisible({ timeout: 15_000 });
  world.data.document = updated;
});

Then("a busca só retorna trechos da versão 2", async ({ world }) => {
  const hits = await world.searchKnowledge(adminToken(world), {
    query: "paginação tamanho máximo da página",
  });
  const ofDocument = hits.filter((hit) => hit.citation.id === currentDocument(world).id);
  expect(ofDocument.length).toBeGreaterThan(0);
  expect([...new Set(ofDocument.map((hit) => hit.citation.version))]).toEqual(["2"]);
  expect(ofDocument.map((hit) => hit.content).join("\n")).toContain("cursor");
});

Then("a versão 1 continua listada no histórico", async ({ world, page }) => {
  const { title } = currentDocument(world);
  await documentItem(page, title)
    .getByRole("button", { name: `Histórico de ${title}` })
    .click();
  const versions = page
    .getByRole("dialog", { name: `Histórico de ${title}` })
    .getByRole("listitem");
  await expect(versions).toHaveCount(2);
  await expect(versions.nth(0)).toContainText("v2");
  await expect(versions.nth(0)).toContainText("Em uso na busca");
  await expect(versions.nth(1)).toContainText("v1");
  await expect(versions.nth(1)).toContainText("guia-api.md");
  await expect(versions.nth(1)).not.toContainText("Em uso na busca");

  const res = await world.call<DocumentBody>(
    "GET",
    `/knowledge/documents/${currentDocument(world).id}`,
    { token: adminToken(world) },
  );
  expect(res.status).toBe(200);
  expect(res.body.versions.map((v) => [v.version, v.ingestionStatus])).toEqual([
    [2, "indexed"],
    [1, "indexed"],
  ]);
});

// ── Formato e tamanho ──
// A tela confere formato e tamanho ao escolher o arquivo: o diálogo de envio nem abre.
When(/^envio "([^"]*)"$/, async ({ world, page }, file: string) => {
  await actor(world, page);
  await openKnowledge(page);
  await dropInput(page).setInputFiles(knowledgeFixturePath(file));
  await expect(page.getByRole("alert").filter({ hasText: file })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
When("envio um PDF acima do limite", async ({ world, page }) => {
  await actor(world, page);
  await openKnowledge(page);
  const name = "manual-completo.pdf";
  await dropInput(page).setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.alloc(KNOWLEDGE_MAX_FILE_BYTES + 1),
  });
  await expect(page.getByRole("alert").filter({ hasText: name })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

// ── PDF sem texto ──
Given("um PDF escaneado sem texto extraível", async ({ world, page }) => {
  await actor(world, page);
  await uploadViaScreen(page, "sem-texto.pdf", "compliance", "tenant");
  world.data.documentTitle = "sem-texto.pdf";
});
When("a ingestão roda", async ({ world }) => {
  const document = await documentByTitle(world, world.data.documentTitle as string);
  world.data.document = await world.waitForIngestion(adminToken(world), document.id, "failed");
});
Then(
  "o documento fica {string} com {string}",
  async ({ world, page }, status: string, reason: string) => {
    const item = documentItem(page, world.data.documentTitle as string);
    await expect(statusTag(item, status)).toBeVisible({ timeout: 15_000 });
    await expect(item.getByText(reason, { exact: true })).toBeVisible();
    expect(currentDocument(world).versions[0]).toMatchObject({
      ingestionStatus: "failed",
      ingestionError: reason,
    });
    expect(currentDocument(world).indexedVersion).toBeNull();
  },
);

// ── Regras sugeridas ──
Given(
  /^"([^"]*)" do tipo "([^"]*)" indexado$/,
  async ({ world }, file: string, docType: string) => {
    world.data.document = await world.indexDocument(adminToken(world), file, {
      fields: { docType },
    });
  },
);

Then("a IA sugere regras como {string}", async ({ world }, title: string) => {
  // A sugestão roda num job depois da indexação: espera a regra aparecer.
  await expect
    .poll(
      async () => {
        const res = await world.call<{ data: Array<{ title: string; status: string }> }>(
          "GET",
          "/rules?status=suggested&pageSize=100",
          { token: adminToken(world) },
        );
        return res.body.data.map((rule) => rule.title);
      },
      { timeout: 30_000 },
    )
    .toContain(title);
  const res = await world.call<{
    data: Array<{
      title: string;
      sourceDocument?: { documentId: string; title: string; version: number } | null;
    }>;
  }>("GET", "/rules?status=suggested&pageSize=100", { token: adminToken(world) });
  const rule = res.body.data.find((item) => item.title === title)!;
  expect(rule.sourceDocument).toEqual({
    documentId: currentDocument(world).id,
    title: currentDocument(world).title,
    version: 1,
  });
  world.data.suggestedTitle = title;
});

Then(
  "elas aparecem em {string} na tela de Regras, citando o documento e a versão",
  async ({ world, page }, tabName: string) => {
    await actor(world, page);
    await page.goto("/regras");
    const tab = page.getByRole("tab", { name: new RegExp(`^${tabName}`) });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    const rule = page.getByRole("listitem").filter({
      has: page.getByRole("heading", {
        level: 2,
        name: world.data.suggestedTitle as string,
        exact: true,
      }),
    });
    await expect(
      rule.getByText(`Sugerida a partir de ${currentDocument(world).title} · versão 1.`, {
        exact: true,
      }),
    ).toBeVisible();
  },
);

// ── Developer não envia documentos ──
When(/^chamo POST \/knowledge\/documents$/, async ({ world }) => {
  await world.uploadDocument(world.me!.token, "politica-lgpd.pdf");
});
