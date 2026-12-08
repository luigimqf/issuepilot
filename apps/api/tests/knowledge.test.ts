// T25 a T29 (feature 006): API da base de conhecimento (RF-010). Storage em arquivo, embedder fake e fila
// fake vêm dos helpers; a ingestão roda aqui pela função do pacote, como o worker faz.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  KNOWLEDGE_MAX_FILE_BYTES,
  KNOWLEDGE_MESSAGES,
  knowledgeDocumentListSchema,
  knowledgeDocumentSchema,
  knowledgeSearchResultSchema,
  type KnowledgeDocument,
} from "@issue-pilot/contracts";
import { aiUsageRepo, repositoriesRepo, rulesRepo } from "@issue-pilot/db";
import { EmbeddingsUnavailableError, ingestDocumentVersion } from "@issue-pilot/knowledge";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  seedTenant,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const newTenant = (name = "Acme") =>
  seedTenant(t.db, {
    name,
    projects: ["Pagamentos", "Checkout"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      po: { roles: [{ roleKey: "po" }] },
      poPag: { roles: [{ roleKey: "po", project: "Pagamentos" }] },
      lead: { roles: [{ roleKey: "tech_lead" }] },
      dev: { roles: [{ roleKey: "developer" }] },
      devPag: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
      auditor: { roles: [{ roleKey: "auditor" }] },
    },
  });

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(resolve(import.meta.dirname, "../../../tests/fixtures/knowledge", name)),
  );
const text = (value: string) => new TextEncoder().encode(value);
const token = (tenant: SeededTenant, user: string) => tenant.users[user]!.token;

interface UploadOptions {
  file?: { name: string; bytes: Uint8Array } | null;
  fields?: Record<string, string>;
  user?: string;
}

/** Envio multipart, como o console faz. */
async function send(tenant: SeededTenant, path: string, options: UploadOptions = {}) {
  const form = new FormData();
  const file =
    options.file === undefined
      ? { name: "politica-lgpd.pdf", bytes: fixture("politica-lgpd.pdf") }
      : options.file;
  if (file) form.append("file", new Blob([file.bytes]), file.name);
  for (const [key, value] of Object.entries(options.fields ?? {})) form.append(key, value);
  const response = await fetch(`${t.baseUrl}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token(tenant, options.user ?? "po")}` },
    body: form,
  });
  const body = await response.text();
  return {
    status: response.status,
    body: (body ? JSON.parse(body) : null) as Record<string, unknown>,
  };
}

const upload = (tenant: SeededTenant, options: UploadOptions = {}) =>
  send(tenant, "/knowledge/documents", {
    ...options,
    fields: { docType: "compliance", scopeType: "tenant", ...options.fields },
  });

async function uploaded(
  tenant: SeededTenant,
  options: UploadOptions = {},
): Promise<KnowledgeDocument> {
  const res = await upload(tenant, options);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return knowledgeDocumentSchema.parse(res.body);
}

const newVersion = (tenant: SeededTenant, documentId: string, options: UploadOptions = {}) =>
  send(tenant, `/knowledge/documents/${documentId}/versions`, options);

const get = (tenant: SeededTenant, id: string, user = "po") =>
  call(t.baseUrl, "GET", `/knowledge/documents/${id}`, { token: token(tenant, user) });

async function fetched(tenant: SeededTenant, id: string, user = "po"): Promise<KnowledgeDocument> {
  const res = await get(tenant, id, user);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return knowledgeDocumentSchema.parse(res.body);
}

async function listed(tenant: SeededTenant, query = "", user = "po") {
  const res = await call(t.baseUrl, "GET", `/knowledge/documents${query}`, {
    token: token(tenant, user),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const body = knowledgeDocumentListSchema.parse(res.body);
  return { documents: body.data!, meta: body.meta! };
}

const archive = (tenant: SeededTenant, id: string, user = "po") =>
  call(t.baseUrl, "DELETE", `/knowledge/documents/${id}`, { token: token(tenant, user) });

const search = (tenant: SeededTenant, body: unknown, user = "dev") =>
  call(t.baseUrl, "POST", "/knowledge/search", { token: token(tenant, user), body });

async function hits(tenant: SeededTenant, body: unknown, user = "dev") {
  const res = await search(tenant, body, user);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return knowledgeSearchResultSchema.parse(res.body).data!;
}

/** Roda a ingestão da versão mais nova do documento, como o worker. */
async function index(tenant: SeededTenant, doc: KnowledgeDocument) {
  const result = await ingestDocumentVersion(
    { db: t.db, storage: t.knowledge.storage, embedder: t.knowledge.embedder },
    { tenantId: tenant.id, versionId: doc.versions[0]!.id },
  );
  expect(result.status).toBe("indexed");
}

async function indexedDocument(tenant: SeededTenant, options: UploadOptions = {}) {
  const doc = await uploaded(tenant, options);
  await index(tenant, doc);
  return doc;
}

async function repository(
  tenant: SeededTenant,
  project: string,
  fullName: string,
): Promise<string> {
  const id = uuidv7();
  await t.db.withTenant(tenant.id, (tx) =>
    repositoriesRepo.insertRepository(tx, {
      id,
      tenantId: tenant.id,
      projectId: tenant.projects[project]!,
      provider: "github",
      externalId: uuidv7(),
      fullName,
      defaultBranch: "main",
    }),
  );
  return id;
}

const guide = (name = "guia-api.md") => ({ name, bytes: fixture(name) });

describe("POST /knowledge/documents", () => {
  it("202: versão 1 na fila, arquivo no storage, evento e job enfileirado", async () => {
    const tenant = await newTenant();
    const doc = await uploaded(tenant, { fields: { title: "  Política LGPD  " } });
    expect(doc).toMatchObject({
      title: "Política LGPD",
      docType: "compliance",
      scopeType: "tenant",
      scopeId: null,
      scopeName: null,
      currentVersion: 1,
      indexedVersion: null,
      archivedAt: null,
    });
    expect(doc.versions).toHaveLength(1);
    expect(doc.versions[0]).toMatchObject({
      version: 1,
      fileName: "politica-lgpd.pdf",
      mimeType: "application/pdf",
      sizeBytes: fixture("politica-lgpd.pdf").length,
      ingestionStatus: "pending",
      ingestionError: null,
      uploadedBy: tenant.users.po!.id,
      uploadedByName: "Po",
    });

    const stored = await t.knowledge.storage.get(`tenants/${tenant.id}/knowledge/${doc.id}/1`);
    expect(stored).toEqual(fixture("politica-lgpd.pdf"));

    const events = await eventsOf(t.db, tenant.id, "knowledge.document_uploaded");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorType: "user", actorId: tenant.users.po!.id });
    expect(events[0]!.payload).toMatchObject({
      documentId: doc.id,
      documentVersionId: doc.versions[0]!.id,
      version: 1,
      docType: "compliance",
      scopeType: "tenant",
      mimeType: "application/pdf",
    });
    expect(JSON.stringify(events[0]!.payload)).not.toContain("LGPD");

    expect(t.knowledgeQueue.forDocument(doc.id)).toEqual([
      { tenantId: tenant.id, documentId: doc.id, versionId: doc.versions[0]!.id },
    ]);
  });

  it("sem título, vale o nome do arquivo; Markdown é aceito", async () => {
    const tenant = await newTenant();
    const doc = await uploaded(tenant, { file: guide(), fields: { docType: "api_docs" } });
    expect(doc.title).toBe("guia-api.md");
    expect(doc.versions[0]).toMatchObject({ mimeType: "text/markdown", fileName: "guia-api.md" });
  });

  it("escopo de projeto e de repositório: grava o escopo e resolve o nome", async () => {
    const tenant = await newTenant();
    const repositoryId = await repository(tenant, "Pagamentos", "acme/payments");
    const ofProject = await uploaded(tenant, {
      fields: { scopeType: "project", scopeId: tenant.projects.Pagamentos! },
    });
    const ofRepository = await uploaded(tenant, {
      fields: { scopeType: "repository", scopeId: repositoryId },
    });
    expect(ofProject).toMatchObject({ scopeType: "project", scopeName: "Pagamentos" });
    expect(ofRepository).toMatchObject({ scopeType: "repository", scopeName: "acme/payments" });
    const events = await eventsOf(t.db, tenant.id, "knowledge.document_uploaded");
    expect(events.map((e) => e.projectId)).toEqual([
      tenant.projects.Pagamentos,
      tenant.projects.Pagamentos,
    ]);
  });

  it("400: sem arquivo, título curto e escopo sem alvo, com os textos da tela", async () => {
    const tenant = await newTenant();
    const noFile = await upload(tenant, { file: null });
    expect(noFile.status).toBe(400);
    expect(noFile.body).toMatchObject({
      code: "VALIDATION_ERROR",
      message: KNOWLEDGE_MESSAGES.noFile,
    });

    const shortTitle = await upload(tenant, { fields: { title: "a" } });
    expect(shortTitle.status).toBe(400);
    expect(shortTitle.body.message).toBe(KNOWLEDGE_MESSAGES.titleTooShort);

    const noProject = await upload(tenant, { fields: { scopeType: "project" } });
    expect(noProject.status).toBe(400);
    expect(noProject.body.message).toBe(KNOWLEDGE_MESSAGES.noProject);

    const noRepository = await upload(tenant, { fields: { scopeType: "repository", scopeId: "" } });
    expect(noRepository.body.message).toBe(KNOWLEDGE_MESSAGES.noRepository);

    const badType = await upload(tenant, { fields: { docType: "manual" } });
    expect(badType.status).toBe(400);
    expect(await eventsOf(t.db, tenant.id, "knowledge.document_uploaded")).toEqual([]);
  });

  it("415: extensão não suportada e conteúdo que não é o que a extensão diz", async () => {
    const tenant = await newTenant();
    const xlsx = await upload(tenant, {
      file: { name: "planilha.xlsx", bytes: fixture("planilha.xlsx") },
    });
    expect(xlsx.status).toBe(415);
    expect(xlsx.body).toEqual({
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Formato não suportado. Envie PDF ou Markdown.",
    });
    const fakePdf = await upload(tenant, {
      file: { name: "falso.pdf", bytes: text("# markdown") },
    });
    expect(fakePdf.status).toBe(415);
    expect(t.knowledgeQueue.jobs.filter((job) => job.tenantId === tenant.id)).toEqual([]);
  });

  it("arquivo com 0 byte: PDF sem a assinatura é 415; Markdown entra e a ingestão o marca vazio", async () => {
    const tenant = await newTenant();
    const emptyPdf = await upload(tenant, { file: { name: "vazio.pdf", bytes: new Uint8Array() } });
    expect(emptyPdf.status).toBe(415);
    expect(emptyPdf.body.message).toBe(KNOWLEDGE_MESSAGES.unsupportedFormat);

    const doc = await uploaded(tenant, {
      file: { name: "vazio.md", bytes: new Uint8Array() },
      fields: { docType: "api_docs" },
    });
    expect(doc.versions[0]).toMatchObject({ sizeBytes: 0, ingestionStatus: "pending" });
    const result = await ingestDocumentVersion(
      { db: t.db, storage: t.knowledge.storage, embedder: t.knowledge.embedder },
      { tenantId: tenant.id, versionId: doc.versions[0]!.id },
    );
    expect(result).toEqual({ status: "failed", reason: "no_text" });
    expect((await fetched(tenant, doc.id)).versions[0]).toMatchObject({
      ingestionStatus: "failed",
      ingestionError: KNOWLEDGE_MESSAGES.emptyFile,
    });
  });

  it("NUL no título sai antes de gravar; no nome do arquivo, o multipart recusa (nunca 500)", async () => {
    const tenant = await newTenant();
    const doc = await uploaded(tenant, {
      file: { name: "guia-api.md", bytes: fixture("guia-api.md") },
      fields: { title: "Guia\u0000 da API", docType: "api_docs" },
    });
    expect(doc.title).toBe("Guia da API");
    const named = await upload(tenant, {
      file: { name: "guia\u0000.md", bytes: fixture("guia-api.md") },
      fields: { docType: "api_docs" },
    });
    // NUL no nome do arquivo o leitor do multipart já recusa, antes da API (400, não 500).
    expect(named.status).toBe(400);
    expect(named.body).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("413: acima de 20 MB, com o texto da spec", async () => {
    const tenant = await newTenant();
    const big = new Uint8Array(KNOWLEDGE_MAX_FILE_BYTES + 1);
    big.set(text("%PDF-1.4"));
    const res = await upload(tenant, { file: { name: "grande.pdf", bytes: big } });
    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      code: "PAYLOAD_TOO_LARGE",
      message: "Arquivo muito grande. O limite é 20 MB.",
    });
  });

  it("404: projeto de outro tenant, inexistente ou que o usuário não enxerga", async () => {
    const acme = await newTenant();
    const globex = await newTenant("Globex");
    const other = await upload(acme, {
      fields: { scopeType: "project", scopeId: globex.projects.Pagamentos! },
    });
    expect(other.status).toBe(404);
    const missing = await upload(acme, { fields: { scopeType: "repository", scopeId: uuidv7() } });
    expect(missing.status).toBe(404);
    const hidden = await upload(acme, {
      user: "poPag",
      fields: { scopeType: "project", scopeId: acme.projects.Checkout! },
    });
    expect(hidden.status).toBe(404);
  });

  it("403 antes da validação do corpo para quem não tem knowledge.upload em lugar nenhum", async () => {
    const tenant = await newTenant();
    for (const user of ["dev", "devPag", "auditor"]) {
      const res = await upload(tenant, { user, file: null, fields: { docType: "manual" } });
      expect(res.status, user).toBe(403);
      expect(res.body.code).toBe("FORBIDDEN");
    }
  });

  it("PO restrito a um projeto: envia no projeto e no repositório dele; 403 no escopo de tenant", async () => {
    const tenant = await newTenant();
    const repositoryId = await repository(tenant, "Pagamentos", "acme/payments");
    const inProject = await upload(tenant, {
      user: "poPag",
      fields: { scopeType: "project", scopeId: tenant.projects.Pagamentos! },
    });
    expect(inProject.status).toBe(202);
    const inRepository = await upload(tenant, {
      user: "poPag",
      fields: { scopeType: "repository", scopeId: repositoryId },
    });
    expect(inRepository.status).toBe(202);
    const inTenant = await upload(tenant, { user: "poPag" });
    expect(inTenant.status).toBe(403);
  });
});

describe("GET /knowledge/documents e /knowledge/documents/{id}", () => {
  it("lista com filtros, paginação e versões da mais nova para a mais antiga", async () => {
    const tenant = await newTenant();
    const repositoryId = await repository(tenant, "Pagamentos", "acme/payments");
    const lgpd = await uploaded(tenant, { fields: { title: "b-politica" } });
    await uploaded(tenant, {
      file: guide(),
      fields: {
        title: "a-arquitetura",
        docType: "architecture",
        scopeType: "project",
        scopeId: tenant.projects.Pagamentos!,
      },
    });
    await uploaded(tenant, {
      file: guide(),
      fields: {
        title: "c-guia",
        docType: "api_docs",
        scopeType: "repository",
        scopeId: repositoryId,
      },
    });
    await uploaded(tenant, {
      fields: { title: "d-checkout", scopeType: "project", scopeId: tenant.projects.Checkout! },
    });
    await index(tenant, lgpd);
    expect((await newVersion(tenant, lgpd.id)).status).toBe(202);

    const all = await listed(tenant);
    expect(all.meta).toEqual({ page: 1, pageSize: 20, total: 4 });
    expect(all.documents.map((d) => d.title)).toEqual([
      "a-arquitetura",
      "b-politica",
      "c-guia",
      "d-checkout",
    ]);
    const politica = all.documents[1]!;
    expect(politica).toMatchObject({ currentVersion: 2, indexedVersion: 1 });
    expect(politica.versions.map((v) => [v.version, v.ingestionStatus])).toEqual([
      [2, "pending"],
      [1, "indexed"],
    ]);

    const titles = async (query: string, user = "po") =>
      (await listed(tenant, query, user)).documents.map((d) => d.title);
    expect(await titles("?scopeType=project")).toEqual(["a-arquitetura", "d-checkout"]);
    expect(await titles(`?projectId=${tenant.projects.Pagamentos}`)).toEqual([
      "a-arquitetura",
      "c-guia",
    ]);
    expect(await titles("?docType=api_docs")).toEqual(["c-guia"]);
    expect(await titles("?ingestionStatus=indexed")).toEqual([]);
    expect(await titles("?ingestionStatus=pending")).toHaveLength(4);
    const paged = await listed(tenant, "?page=2&pageSize=3");
    expect(paged.meta).toEqual({ page: 2, pageSize: 3, total: 4 });
    expect(paged.documents.map((d) => d.title)).toEqual(["d-checkout"]);

    const invalid = await call(t.baseUrl, "GET", "/knowledge/documents?docType=manual", {
      token: token(tenant, "po"),
    });
    expect(invalid.status).toBe(400);
  });

  it("visibilidade: tenant para todos; projeto e repositório só para quem enxerga o projeto", async () => {
    const tenant = await newTenant();
    const ofTenant = await uploaded(tenant, { fields: { title: "tenant" } });
    const ofPagamentos = await uploaded(tenant, {
      fields: { title: "pagamentos", scopeType: "project", scopeId: tenant.projects.Pagamentos! },
    });
    const ofCheckout = await uploaded(tenant, {
      fields: { title: "checkout", scopeType: "project", scopeId: tenant.projects.Checkout! },
    });
    const titles = async (user: string) =>
      (await listed(tenant, "", user)).documents.map((d) => d.title).sort();
    expect(await titles("dev")).toEqual(["checkout", "pagamentos", "tenant"]);
    expect(await titles("devPag")).toEqual(["pagamentos", "tenant"]);
    expect(await titles("auditor")).toEqual(["checkout", "pagamentos", "tenant"]);

    expect((await get(tenant, ofTenant.id, "devPag")).status).toBe(200);
    expect((await get(tenant, ofPagamentos.id, "devPag")).status).toBe(200);
    expect((await get(tenant, ofCheckout.id, "devPag")).status).toBe(404);
    // Filtro por projeto que o usuário não enxerga: lista vazia.
    expect(
      (await listed(tenant, `?projectId=${tenant.projects.Checkout}`, "devPag")).documents,
    ).toEqual([]);
  });

  it("404 para documento de outro tenant e para id inexistente; sem sessão → 401", async () => {
    const acme = await newTenant();
    const globex = await newTenant("Globex");
    const doc = await uploaded(globex);
    expect((await get(acme, doc.id)).status).toBe(404);
    expect((await get(acme, uuidv7())).status).toBe(404);
    expect((await listed(acme)).documents).toEqual([]);
    expect((await call(t.baseUrl, "GET", "/knowledge/documents")).status).toBe(401);
  });
});

describe("POST /knowledge/documents/{id}/versions", () => {
  it("202: current_version sobe, o formato pode mudar, evento e job da versão nova", async () => {
    const tenant = await newTenant();
    const doc = await uploaded(tenant, { file: guide(), fields: { docType: "api_docs" } });
    const res = await newVersion(tenant, doc.id);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const updated = knowledgeDocumentSchema.parse(res.body);
    expect(updated.currentVersion).toBe(2);
    expect(updated.title).toBe("guia-api.md");
    expect(updated.versions.map((v) => [v.version, v.mimeType, v.fileName])).toEqual([
      [2, "application/pdf", "politica-lgpd.pdf"],
      [1, "text/markdown", "guia-api.md"],
    ]);
    expect(await t.knowledge.storage.get(`tenants/${tenant.id}/knowledge/${doc.id}/2`)).toEqual(
      fixture("politica-lgpd.pdf"),
    );
    const events = await eventsOf(t.db, tenant.id, "knowledge.document_uploaded");
    expect(events.map((e) => (e.payload as { version: number }).version)).toEqual([1, 2]);
    expect(t.knowledgeQueue.forDocument(doc.id).map((job) => job.versionId)).toEqual([
      doc.versions[0]!.id,
      updated.versions[0]!.id,
    ]);
  });

  it("dois envios simultâneos geram as versões 2 e 3", async () => {
    const tenant = await newTenant();
    const doc = await uploaded(tenant);
    const results = await Promise.all([newVersion(tenant, doc.id), newVersion(tenant, doc.id)]);
    expect(results.map((r) => r.status)).toEqual([202, 202]);
    const after = await fetched(tenant, doc.id);
    expect(after.currentVersion).toBe(3);
    expect(after.versions.map((v) => v.version)).toEqual([3, 2, 1]);
  });

  it("409 em documento arquivado; 415 e 413 como no envio; 404 e 403 pelo escopo gravado", async () => {
    const tenant = await newTenant();
    const doc = await uploaded(tenant);
    const xlsx = await newVersion(tenant, doc.id, {
      file: { name: "planilha.xlsx", bytes: fixture("planilha.xlsx") },
    });
    expect(xlsx.status).toBe(415);
    const big = new Uint8Array(KNOWLEDGE_MAX_FILE_BYTES + 1);
    big.set(text("%PDF-1.4"));
    const tooLarge = await newVersion(tenant, doc.id, { file: { name: "grande.pdf", bytes: big } });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body).toEqual({
      code: "PAYLOAD_TOO_LARGE",
      message: KNOWLEDGE_MESSAGES.tooLarge,
    });
    expect((await newVersion(tenant, doc.id, { file: null })).status).toBe(400);
    expect((await newVersion(tenant, uuidv7())).status).toBe(404);
    // PO restrito lê o documento de tenant, mas não o gerencia.
    expect((await newVersion(tenant, doc.id, { user: "poPag" })).status).toBe(403);
    expect((await newVersion(tenant, doc.id, { user: "dev" })).status).toBe(403);

    const ofCheckout = await uploaded(tenant, {
      fields: { scopeType: "project", scopeId: tenant.projects.Checkout! },
    });
    expect((await newVersion(tenant, ofCheckout.id, { user: "poPag" })).status).toBe(404);

    expect((await archive(tenant, doc.id)).status).toBe(204);
    const archived = await newVersion(tenant, doc.id);
    expect(archived.status).toBe(409);
    expect(archived.body).toEqual({ code: "CONFLICT", message: KNOWLEDGE_MESSAGES.archived });
    expect((await fetched(tenant, doc.id)).currentVersion).toBe(1);
  });
});

describe("DELETE /knowledge/documents/{id}", () => {
  it("204: some da lista, continua no detalhe, e repetir não grava segundo evento", async () => {
    const tenant = await newTenant();
    const doc = await uploaded(tenant);
    expect((await archive(tenant, doc.id)).status).toBe(204);
    expect((await listed(tenant)).documents).toEqual([]);
    expect((await fetched(tenant, doc.id)).archivedAt).not.toBeNull();
    expect((await archive(tenant, doc.id)).status).toBe(204);
    const events = await eventsOf(t.db, tenant.id, "knowledge.document_archived");
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({ documentId: doc.id, reason: "manual" });
  });

  it("recusa as sugeridas pendentes do documento, com evento; as ativas não mudam", async () => {
    const tenant = await newTenant();
    const doc = await uploaded(tenant);
    const insert = (title: string) =>
      t.db.withTenant(tenant.id, (tx) =>
        rulesRepo.insertSuggestedRule(tx, {
          id: uuidv7(),
          versionId: uuidv7(),
          tenantId: tenant.id,
          scopeType: "tenant",
          scopeId: null,
          title,
          description: "Da IA.",
          category: "compliance",
          severity: "blocker",
          sourceDocumentVersionId: doc.versions[0]!.id,
        }),
      );
    const pending = await insert("Pendente");
    const approved = await insert("Aprovada");
    await t.db.withTenant(tenant.id, (tx) =>
      rulesRepo.setRuleStatus(tx, approved.id, {
        from: "suggested",
        to: "active",
        approvedBy: tenant.users.lead!.id,
      }),
    );

    expect((await archive(tenant, doc.id)).status).toBe(204);
    const statuses = await t.db.withTenant(tenant.id, async (tx) => [
      (await rulesRepo.findRule(tx, pending.id))!.status,
      (await rulesRepo.findRule(tx, approved.id))!.status,
    ]);
    expect(statuses).toEqual(["rejected", "active"]);
    const rejected = await eventsOf(t.db, tenant.id, "rule.rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.payload).toMatchObject({
      ruleId: pending.id,
      reason: "document_archived",
      documentId: doc.id,
    });
  });

  it("permissão pelo escopo gravado: 403 para quem só lê, 404 para quem não enxerga", async () => {
    const tenant = await newTenant();
    const ofTenant = await uploaded(tenant);
    const ofPagamentos = await uploaded(tenant, {
      fields: { scopeType: "project", scopeId: tenant.projects.Pagamentos! },
    });
    const ofCheckout = await uploaded(tenant, {
      fields: { scopeType: "project", scopeId: tenant.projects.Checkout! },
    });
    expect((await archive(tenant, ofTenant.id, "dev")).status).toBe(403);
    expect((await archive(tenant, ofTenant.id, "poPag")).status).toBe(403);
    expect((await archive(tenant, ofCheckout.id, "poPag")).status).toBe(404);
    expect((await archive(tenant, ofPagamentos.id, "poPag")).status).toBe(204);
    expect((await archive(tenant, uuidv7())).status).toBe(404);
  });
});

describe("POST /knowledge/search", () => {
  it("cita documento e versão; Developer pode buscar; grava o consumo", async () => {
    const tenant = await newTenant();
    const lgpd = await indexedDocument(tenant);
    await indexedDocument(tenant, { file: guide(), fields: { docType: "api_docs" } });
    const found = await hits(tenant, { query: "posso logar CPF?" });
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]).toMatchObject({
      documentVersionId: lgpd.versions[0]!.id,
      citation: { kind: "document", id: lgpd.id, title: "politica-lgpd.pdf", version: "1" },
    });
    expect(found[0]!.content).toContain("logar CPF");
    expect(found[0]!.score).toBeGreaterThan(0);

    const records = await t.db.withTenant(tenant.id, (tx) => aiUsageRepo.listAiUsage(tx));
    expect(records.at(-1)).toMatchObject({ operation: "embedding", provider: "fake" });
    // Duas ingestões e uma busca.
    expect(records).toHaveLength(3);
  });

  it("sem repositório, só documentos de tenant; com ele, tenant + projeto + repositório", async () => {
    const tenant = await newTenant();
    const payments = await repository(tenant, "Pagamentos", "acme/payments");
    const checkout = await repository(tenant, "Checkout", "acme/checkout");
    await indexedDocument(tenant, { fields: { title: "tenant" } });
    await indexedDocument(tenant, {
      fields: { title: "pagamentos", scopeType: "project", scopeId: tenant.projects.Pagamentos! },
    });
    await indexedDocument(tenant, {
      fields: { title: "checkout", scopeType: "project", scopeId: tenant.projects.Checkout! },
    });
    await indexedDocument(tenant, {
      fields: { title: "payments-repo", scopeType: "repository", scopeId: payments },
    });
    const titles = async (body: Record<string, unknown>) =>
      [
        ...new Set(
          (await hits(tenant, { query: "posso logar CPF?", limit: 20, ...body })).map(
            (hit) => hit.citation.title,
          ),
        ),
      ].sort();
    expect(await titles({})).toEqual(["tenant"]);
    expect(await titles({ repositoryId: payments })).toEqual([
      "pagamentos",
      "payments-repo",
      "tenant",
    ]);
    expect(await titles({ repositoryId: checkout })).toEqual(["checkout", "tenant"]);
  });

  it("docTypes e limit", async () => {
    const tenant = await newTenant();
    await indexedDocument(tenant, { fields: { title: "compliance" } });
    await indexedDocument(tenant, { fields: { title: "arquitetura", docType: "architecture" } });
    const onlyArchitecture = await hits(tenant, {
      query: "posso logar CPF?",
      docTypes: ["architecture"],
    });
    expect([...new Set(onlyArchitecture.map((hit) => hit.citation.title))]).toEqual([
      "arquitetura",
    ]);
    expect(await hits(tenant, { query: "posso logar CPF?", limit: 1 })).toHaveLength(1);
  });

  it("só a versão indexada mais recente; a anterior responde enquanto a nova indexa; arquivado fica fora", async () => {
    const tenant = await newTenant();
    const doc = await indexedDocument(tenant, { file: guide(), fields: { docType: "api_docs" } });
    const pending = await newVersion(tenant, doc.id, { file: guide("guia-api-v2.md") });
    const query = { query: "paginação tamanho máximo da página" };
    expect((await hits(tenant, query)).map((hit) => hit.citation.version)).toContain("1");
    expect((await hits(tenant, query)).map((hit) => hit.citation.version)).not.toContain("2");

    await index(tenant, knowledgeDocumentSchema.parse(pending.body));
    const after = await hits(tenant, query);
    expect([...new Set(after.map((hit) => hit.citation.version))]).toEqual(["2"]);
    expect(after.map((hit) => hit.content).join("\n")).toContain("cursor");

    await archive(tenant, doc.id);
    expect(await hits(tenant, query)).toEqual([]);
  });

  it("documento de outro tenant nunca aparece", async () => {
    const acme = await newTenant();
    const globex = await newTenant("Globex");
    await indexedDocument(globex);
    expect(await hits(acme, { query: "posso logar CPF?" })).toEqual([]);
    expect((await hits(globex, { query: "posso logar CPF?" })).length).toBeGreaterThan(0);
  });

  it("404 para repositório inexistente, de outro tenant ou de projeto sem acesso", async () => {
    const acme = await newTenant();
    const globex = await newTenant("Globex");
    const checkout = await repository(acme, "Checkout", "acme/checkout");
    const other = await repository(globex, "Pagamentos", "globex/payments");
    const query = { query: "posso logar CPF?" };
    expect((await search(acme, { ...query, repositoryId: uuidv7() })).status).toBe(404);
    expect((await search(acme, { ...query, repositoryId: other })).status).toBe(404);
    expect((await search(acme, { ...query, repositoryId: checkout }, "devPag")).status).toBe(404);
    expect((await search(acme, { ...query, repositoryId: checkout }, "dev")).status).toBe(200);
  });

  it("400 para consulta curta ou limite fora da faixa; 401 sem sessão", async () => {
    const tenant = await newTenant();
    expect((await search(tenant, { query: "ab" })).status).toBe(400);
    expect((await search(tenant, { query: "abc", limit: 21 })).status).toBe(400);
    expect((await search(tenant, {})).status).toBe(400);
    expect(
      (await call(t.baseUrl, "POST", "/knowledge/search", { body: { query: "abc" } })).status,
    ).toBe(401);
  });

  it("503 com o serviço de embeddings fora, com o texto da tela", async () => {
    const tenant = await newTenant();
    t.knowledge.embedder.failNext(new EmbeddingsUnavailableError("fora do ar"));
    const res = await search(tenant, { query: "posso logar CPF?" });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      code: "SERVICE_UNAVAILABLE",
      message: KNOWLEDGE_MESSAGES.searchUnavailable,
    });
  });

  it("503 com resposta cobrada fora do formato: o consumo do embedding é gravado mesmo assim", async () => {
    const tenant = await newTenant();
    t.knowledge.embedder.failNext(
      new EmbeddingsUnavailableError("fora do formato", [
        { provider: "fake", model: "fake-embeddings", inputTokens: 9, outputTokens: 0 },
      ]),
    );
    const res = await search(tenant, { query: "posso logar CPF?" });
    expect(res.status).toBe(503);
    const records = await t.db.withTenant(tenant.id, (tx) => aiUsageRepo.listAiUsage(tx));
    expect(records.map((r) => [r.operation, r.inputTokens])).toEqual([["embedding", 9]]);
  });
});
