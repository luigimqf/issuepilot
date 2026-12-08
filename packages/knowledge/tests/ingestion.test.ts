// Ingestão e busca (feature 006) contra Postgres real, com storage em arquivo e embedder fake.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  EmbeddingsUnavailableError,
  FakeEmbedder,
  type Embedder,
} from "@issue-pilot/ai/embeddings";
import {
  aiUsageRepo,
  createDbClient,
  enterTenant,
  eventsRepo,
  identityRepo,
  knowledgeRepo,
  type DbClient,
  type KnowledgeDocumentView,
} from "@issue-pilot/db";
import { INGESTION_ERROR_MESSAGES, KNOWLEDGE_MAX_INGESTION_CLAIMS } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FileSystemDocumentStorage,
  ingestDocumentVersion,
  searchKnowledge,
  StorageUnavailableError,
  type DocumentStorage,
} from "../src/index.js";

let db: DbClient;
let storage: FileSystemDocumentStorage;

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 3 });
  storage = new FileSystemDocumentStorage(mkdtempSync(join(tmpdir(), "ip-ingest-")));
});
afterAll(async () => {
  await db.close();
});

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(resolve(import.meta.dirname, "../../../tests/fixtures/knowledge", name)),
  );
const text = (value: string) => new TextEncoder().encode(value);

type Tenant = { tenantId: string; userId: string };

async function createTenant(): Promise<Tenant> {
  const tenantId = uuidv7();
  const userId = uuidv7();
  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: tenantId,
      name: "Conhecimento",
      slug: `conhecimento-${tenantId.slice(-12)}`,
      workosOrganizationId: `org_${tenantId}`,
    });
    await enterTenant(tx, tenantId);
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `po@${tenantId}.test`,
      name: "Paula PO",
    });
  });
  return { tenantId, userId };
}

/** Documento com a versão 1 pendente e o arquivo no storage. */
async function upload(
  t: Tenant,
  fileName: string,
  bytes: Uint8Array,
  docType: "compliance" | "api_docs" | "glossary" = "compliance",
): Promise<KnowledgeDocumentView> {
  const mimeType = fileName.endsWith(".pdf") ? "application/pdf" : "text/markdown";
  const doc = await db.withTenant(t.tenantId, (tx) =>
    knowledgeRepo.insertDocument(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: t.tenantId,
      title: fileName,
      docType,
      scopeType: "tenant",
      scopeId: null,
      uploadedBy: t.userId,
      file: { fileName, mimeType, sizeBytes: bytes.length, sha256: "a".repeat(64) },
    }),
  );
  await storage.put(doc.versions[0]!.storageKey, bytes, mimeType);
  return doc;
}

async function uploadVersion(t: Tenant, doc: KnowledgeDocumentView, bytes: Uint8Array) {
  const updated = await db.withTenant(t.tenantId, (tx) =>
    knowledgeRepo.addDocumentVersion(tx, doc.id, {
      versionId: uuidv7(),
      uploadedBy: t.userId,
      file: {
        fileName: doc.title,
        mimeType: "text/markdown",
        sizeBytes: bytes.length,
        sha256: "b".repeat(64),
      },
    }),
  );
  await storage.put(updated!.versions[0]!.storageKey, bytes, "text/markdown");
  return updated!.versions[0]!;
}

const ingest = (
  t: Tenant,
  versionId: string,
  options: {
    embedder?: Embedder;
    storage?: DocumentStorage;
    lastAttempt?: boolean;
  } = {},
) =>
  ingestDocumentVersion(
    { db, storage: options.storage ?? storage, embedder: options.embedder ?? new FakeEmbedder() },
    { tenantId: t.tenantId, versionId },
    { lastAttempt: options.lastAttempt },
  );

const reload = (t: Tenant, documentId: string) =>
  db.withTenant(t.tenantId, async (tx) => (await knowledgeRepo.findDocument(tx, documentId))!);
const events = (t: Tenant, type: string) =>
  db.withTenant(t.tenantId, (tx) => eventsRepo.listEventsByType(tx, type));
const usage = (t: Tenant) => db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));
const chunksOf = (t: Tenant, versionId: string) =>
  db.withTenant(t.tenantId, (tx) => knowledgeRepo.listVersionChunks(tx, versionId));

describe("ingestDocumentVersion", () => {
  it("indexa o PDF: trechos, status, evento e consumo de embedding", async () => {
    const t = await createTenant();
    const doc = await upload(t, "politica-lgpd.pdf", fixture("politica-lgpd.pdf"));
    const versionId = doc.versions[0]!.id;
    const embedder = new FakeEmbedder();

    const result = await ingest(t, versionId, { embedder });
    expect(result).toMatchObject({ status: "indexed", superseded: false, suggestRules: true });

    const after = await reload(t, doc.id);
    expect(after.indexedVersion).toBe(1);
    expect(after.versions[0]).toMatchObject({ ingestionStatus: "indexed", ingestionError: null });
    const chunks = await chunksOf(t, versionId);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.map((c) => c.content).join("\n")).toContain("Nenhum sistema pode logar CPF");
    expect(embedder.calls).toHaveLength(1);
    expect(embedder.calls[0]).toMatchObject({ inputType: "document" });
    expect(embedder.calls[0]!.texts).toHaveLength(chunks.length);

    const indexed = await events(t, "knowledge.document_indexed");
    expect(indexed).toHaveLength(1);
    expect(indexed[0]).toMatchObject({ actorType: "system", actorId: null });
    expect(indexed[0]!.payload).toMatchObject({
      documentId: doc.id,
      documentVersionId: versionId,
      version: 1,
      docType: "compliance",
      scopeType: "tenant",
      mimeType: "application/pdf",
      chunks: chunks.length,
    });
    expect(JSON.stringify(indexed[0]!.payload)).not.toContain("politica-lgpd");

    const records = await usage(t);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      operation: "embedding",
      provider: "fake",
      outputTokens: 0,
      issueId: null,
    });
    expect(records[0]!.inputTokens).toBeGreaterThan(0);
  });

  it("tipo fora da lista de sugestão indexa sem pedir regras", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    const result = await ingest(t, doc.versions[0]!.id);
    expect(result).toMatchObject({ status: "indexed", suggestRules: false });
    const chunks = await chunksOf(t, doc.versions[0]!.id);
    expect(chunks.map((c) => c.heading)).toEqual(["Paginação", "Erros", "Versionamento"]);
  });

  it("segunda entrega do mesmo job não duplica trechos, evento nem consumo", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    const versionId = doc.versions[0]!.id;
    await ingest(t, versionId);
    const before = await chunksOf(t, versionId);
    expect(await ingest(t, versionId)).toEqual({ status: "skipped" });
    expect(await chunksOf(t, versionId)).toEqual(before);
    expect(await events(t, "knowledge.document_indexed")).toHaveLength(1);
    expect(await usage(t)).toHaveLength(1);
  });

  it("PDF sem texto: falha com o texto da spec e evento, sem chamar o embedder", async () => {
    const t = await createTenant();
    const doc = await upload(t, "sem-texto.pdf", fixture("sem-texto.pdf"));
    const embedder = new FakeEmbedder();
    const result = await ingest(t, doc.versions[0]!.id, { embedder });
    expect(result).toEqual({ status: "failed", reason: "no_text" });
    expect(embedder.calls).toHaveLength(0);
    const after = await reload(t, doc.id);
    expect(after.versions[0]).toMatchObject({
      ingestionStatus: "failed",
      ingestionError: "Não encontramos texto neste PDF. Envie uma versão com texto selecionável.",
    });
    expect(after.indexedVersion).toBeNull();
    const failed = await events(t, "knowledge.document_ingestion_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]!.payload).toMatchObject({ documentId: doc.id, reason: "no_text" });
    expect(await usage(t)).toEqual([]);
  });

  it("Markdown vazio e PDF corrompido falham de forma definitiva, cada um com o seu motivo", async () => {
    const t = await createTenant();
    const empty = await upload(t, "vazio.md", text("  \n"), "api_docs");
    const broken = await upload(t, "quebrado.pdf", text("%PDF-1.4 lixo"));
    expect(await ingest(t, empty.versions[0]!.id)).toEqual({ status: "failed", reason: "no_text" });
    expect(await ingest(t, broken.versions[0]!.id)).toEqual({
      status: "failed",
      reason: "unreadable",
    });
    expect((await reload(t, empty.id)).versions[0]!.ingestionError).toBe(
      INGESTION_ERROR_MESSAGES.emptyFile,
    );
    expect((await reload(t, broken.id)).versions[0]!.ingestionError).toBe(
      INGESTION_ERROR_MESSAGES.unreadable,
    );
  });

  it("embedder fora: o erro sobe, a versão volta para a fila e a nova tentativa indexa", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    const versionId = doc.versions[0]!.id;
    const embedder = new FakeEmbedder();
    embedder.failNext(new EmbeddingsUnavailableError("fora do ar"));

    await expect(ingest(t, versionId, { embedder })).rejects.toBeInstanceOf(
      EmbeddingsUnavailableError,
    );
    const pending = await reload(t, doc.id);
    expect(pending.versions[0]).toMatchObject({ ingestionStatus: "pending", ingestionError: null });
    expect(await events(t, "knowledge.document_ingestion_failed")).toEqual([]);

    expect(await ingest(t, versionId, { embedder })).toMatchObject({ status: "indexed" });
  });

  it("na última tentativa, a falha passageira vira Falhou com o texto genérico", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    const embedder = new FakeEmbedder();
    embedder.failNext(new EmbeddingsUnavailableError("fora do ar"));
    const result = await ingest(t, doc.versions[0]!.id, { embedder, lastAttempt: true });
    expect(result).toEqual({ status: "failed", reason: "unavailable" });
    expect((await reload(t, doc.id)).versions[0]).toMatchObject({
      ingestionStatus: "failed",
      ingestionError: "Não foi possível indexar o documento. Envie o arquivo de novo.",
    });
    const failed = await events(t, "knowledge.document_ingestion_failed");
    expect(failed[0]!.payload).toMatchObject({ reason: "unavailable" });
  });

  it("storage fora também é falha passageira", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    const down: DocumentStorage = {
      put: async () => {},
      get: async () => {
        throw new StorageUnavailableError("get");
      },
    };
    await expect(ingest(t, doc.versions[0]!.id, { storage: down })).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
    expect((await reload(t, doc.id)).versions[0]!.ingestionStatus).toBe("pending");
  });

  it("consumo dos lotes respondidos é gravado mesmo quando um lote seguinte falha", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    const embedder = new FakeEmbedder();
    embedder.failNext(
      new EmbeddingsUnavailableError("lote 2 falhou", [
        { provider: "fake", model: "fake-embeddings", inputTokens: 77, outputTokens: 0 },
      ]),
    );
    await expect(ingest(t, doc.versions[0]!.id, { embedder })).rejects.toBeInstanceOf(
      EmbeddingsUnavailableError,
    );
    const records = await usage(t);
    expect(records.map((r) => [r.operation, r.inputTokens])).toEqual([["embedding", 77]]);
  });

  it("segredo no texto vira marcador no trecho gravado e no texto enviado ao embedder", async () => {
    const t = await createTenant();
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const doc = await upload(
      t,
      "guia-de-codigo.md",
      text(`# Testes\n\nUse a chave ${secret} só no ambiente local.`),
      "api_docs",
    );
    const embedder = new FakeEmbedder();
    await ingest(t, doc.versions[0]!.id, { embedder });
    const [chunk] = await chunksOf(t, doc.versions[0]!.id);
    expect(chunk!.content).not.toContain(secret);
    expect(chunk!.content).toContain("[segredo removido]");
    expect(embedder.calls[0]!.texts.join("\n")).not.toContain(secret);
  });

  it("chave privada no fim de um trecho não vaza pela sobreposição do trecho seguinte", async () => {
    const t = await createTenant();
    const keyLine = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";
    const pem = [
      "-----BEGIN PRIVATE KEY-----",
      ...Array.from({ length: 9 }, () => keyLine),
      "-----END PRIVATE KEY-----",
    ].join("\n");
    const paragraph = (label: string) => `${label} `.repeat(200).trim();
    // Dois parágrafos e a chave cabem no primeiro trecho; sem a varredura antes da divisão, o parágrafo
    // seguinte abriria o segundo trecho, que começaria com a sobreposição (o fim da chave, sem o BEGIN).
    const body = [paragraph("alfa"), paragraph("beta"), pem, paragraph("gama"), paragraph("delta")];
    const doc = await upload(
      t,
      "guia-de-chaves.md",
      text(`# Chaves\n\n${body.join("\n\n")}\n\n${paragraph("omega")}`),
      "api_docs",
    );
    const embedder = new FakeEmbedder();
    await ingest(t, doc.versions[0]!.id, { embedder });
    const chunks = await chunksOf(t, doc.versions[0]!.id);
    expect(chunks.length).toBeGreaterThan(1);
    const stored = chunks.map((c) => c.content).join("\n");
    const sent = embedder.calls.flatMap((call) => call.texts).join("\n");
    for (const content of [stored, sent]) {
      expect(content).not.toContain(keyLine);
      expect(content).not.toContain("PRIVATE KEY");
    }
    expect(stored).toContain("[segredo removido]");
  });

  it("Markdown só com títulos falha como arquivo vazio e não tira a versão anterior da busca", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    await ingest(t, doc.versions[0]!.id);
    const before = await chunksOf(t, doc.versions[0]!.id);
    const v2 = await uploadVersion(t, doc, text("# Guia da API\n\n## Paginação\n\n## Erros\n"));
    const embedder = new FakeEmbedder();
    expect(await ingest(t, v2.id, { embedder })).toEqual({ status: "failed", reason: "no_text" });
    expect(embedder.calls).toEqual([]);
    const after = await reload(t, doc.id);
    expect(after.indexedVersion).toBe(1);
    expect(after.versions[0]).toMatchObject({
      ingestionStatus: "failed",
      ingestionError: INGESTION_ERROR_MESSAGES.emptyFile,
    });
    expect(await chunksOf(t, doc.versions[0]!.id)).toHaveLength(before.length);
  });

  it("versão assumida vezes demais (o worker caiu no meio em todas) fica Falhou sem novo embedding", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    const versionId = doc.versions[0]!.id;
    // Cinco vezes assumida e devolvida à fila, como nas retomadas da varredura.
    for (let claim = 0; claim < KNOWLEDGE_MAX_INGESTION_CLAIMS; claim += 1) {
      await db.withTenant(t.tenantId, async (tx) => {
        expect(
          await knowledgeRepo.claimVersionForIngestion(tx, versionId, new Date(0)),
        ).not.toBeNull();
        await knowledgeRepo.releaseVersionForRetry(tx, versionId);
      });
    }
    const embedder = new FakeEmbedder();
    expect(await ingest(t, versionId, { embedder })).toEqual({
      status: "failed",
      reason: "unavailable",
    });
    expect(embedder.calls).toEqual([]);
    expect((await reload(t, doc.id)).versions[0]).toMatchObject({
      ingestionStatus: "failed",
      ingestionError: INGESTION_ERROR_MESSAGES.failed,
    });
    expect(await events(t, "knowledge.document_ingestion_failed")).toHaveLength(1);
  });

  it("a versão nova substitui os trechos da anterior e passa a ser a indexada", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    await ingest(t, doc.versions[0]!.id);
    const v2 = await uploadVersion(t, doc, fixture("guia-api-v2.md"));
    expect(await ingest(t, v2.id)).toMatchObject({ status: "indexed", superseded: false });
    expect((await reload(t, doc.id)).indexedVersion).toBe(2);
    expect(await chunksOf(t, doc.versions[0]!.id)).toEqual([]);
    const current = await chunksOf(t, v2.id);
    expect(current.map((c) => c.content).join("\n")).toContain("paginação por cursor");
  });

  it("versão mais antiga que termina depois não vira a indexada nem pede regras", async () => {
    const t = await createTenant();
    const doc = await upload(t, "politica.md", text("# LGPD\n\nSem dados pessoais em logs."));
    const v2 = await uploadVersion(t, doc, text("# LGPD\n\nSem dados pessoais em logs, v2."));
    await ingest(t, v2.id);
    const embedder = new FakeEmbedder();
    const late = await ingest(t, doc.versions[0]!.id, { embedder });
    expect(late).toMatchObject({ status: "indexed", superseded: true, suggestRules: false });
    expect((await reload(t, doc.id)).indexedVersion).toBe(2);
    // A versão nova já estava indexada quando esta foi assumida: nenhum embedding é gerado (nem cobrado).
    expect(embedder.calls).toEqual([]);
    expect(await chunksOf(t, doc.versions[0]!.id)).toEqual([]);
  });

  it("gravação dos trechos recusada: volta para a fila e, na última tentativa, fica Falhou", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    const versionId = doc.versions[0]!.id;
    // Vetor com dimensão errada: o banco recusa a gravação sempre, como faria com um dado inválido.
    const calls: string[][] = [];
    const broken: Embedder = {
      embed: async (texts) => {
        calls.push([...texts]);
        return { embeddings: texts.map(() => [1, 2, 3]), usages: [] };
      },
    };

    await expect(ingest(t, versionId, { embedder: broken })).rejects.toThrow();
    // Não fica presa em `processing` (a varredura a retomaria para sempre, gerando embeddings a cada vez).
    expect((await reload(t, doc.id)).versions[0]).toMatchObject({
      ingestionStatus: "pending",
      ingestionError: null,
    });

    const result = await ingest(t, versionId, { embedder: broken, lastAttempt: true });
    expect(result).toEqual({ status: "failed", reason: "unavailable" });
    expect((await reload(t, doc.id)).versions[0]).toMatchObject({
      ingestionStatus: "failed",
      ingestionError: INGESTION_ERROR_MESSAGES.failed,
    });
    expect(await events(t, "knowledge.document_ingestion_failed")).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(await chunksOf(t, versionId)).toEqual([]);
  });

  it("caractere NUL no texto extraído não impede a gravação dos trechos", async () => {
    const t = await createTenant();
    // O detector de formato recusa NUL num Markdown enviado; o PDF.js pode devolvê-lo na extração.
    const doc = await upload(t, "politica.md", text("# LGPD\n\nSem dados\u0000 pessoais em logs."));
    expect(await ingest(t, doc.versions[0]!.id)).toMatchObject({ status: "indexed" });
    const [chunk] = await chunksOf(t, doc.versions[0]!.id);
    expect(chunk!.content).toContain("Sem dados pessoais em logs.");
  });

  it("versão de documento arquivado não é assumida nem gera embeddings", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    await db.withTenant(t.tenantId, (tx) => knowledgeRepo.archiveDocument(tx, doc.id));
    const embedder = new FakeEmbedder();
    expect(await ingest(t, doc.versions[0]!.id, { embedder })).toEqual({ status: "skipped" });
    expect(embedder.calls).toEqual([]);
    expect((await reload(t, doc.id)).versions[0]!.ingestionStatus).toBe("pending");
  });
});

describe("searchKnowledge", () => {
  const scopes = [{ scopeType: "tenant" as const, scopeId: null }];

  it("devolve trechos com score e citação, e grava o consumo da consulta", async () => {
    const t = await createTenant();
    const lgpd = await upload(t, "politica-lgpd.pdf", fixture("politica-lgpd.pdf"));
    const api = await upload(t, "guia-api.md", fixture("guia-api.md"), "api_docs");
    await ingest(t, lgpd.versions[0]!.id);
    await ingest(t, api.versions[0]!.id);
    const embedder = new FakeEmbedder();

    const hits = await searchKnowledge(
      { db, embedder },
      { tenantId: t.tenantId, query: "posso logar CPF?", scopes, limit: 3 },
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]).toMatchObject({
      documentId: lgpd.id,
      documentVersionId: lgpd.versions[0]!.id,
      title: "politica-lgpd.pdf",
      version: 1,
    });
    expect(hits[0]!.content).toContain("logar CPF");
    expect(hits[0]!.score).toBeGreaterThan(hits.at(-1)!.score - 1e-9);
    expect(embedder.calls).toEqual([{ texts: ["posso logar CPF?"], inputType: "query" }]);

    const records = await usage(t);
    expect(records.at(-1)).toMatchObject({ operation: "embedding", provider: "fake" });
    expect(records).toHaveLength(3);
  });

  it("a consulta passa pela varredura de segredos antes de ir ao embedder", async () => {
    const t = await createTenant();
    const embedder = new FakeEmbedder();
    await searchKnowledge(
      { db, embedder },
      {
        tenantId: t.tenantId,
        query: "onde uso a chave sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789?",
        scopes,
        limit: 3,
      },
    );
    expect(embedder.calls[0]!.texts[0]).not.toContain("sk-ant-api03");
    expect(embedder.calls[0]!.texts[0]).toContain("[segredo removido]");
  });

  it("embedder fora: EmbeddingsUnavailableError, sem consumo gravado", async () => {
    const t = await createTenant();
    const embedder = new FakeEmbedder();
    embedder.failNext(new EmbeddingsUnavailableError("fora do ar"));
    await expect(
      searchKnowledge(
        { db, embedder },
        { tenantId: t.tenantId, query: "qualquer", scopes, limit: 3 },
      ),
    ).rejects.toBeInstanceOf(EmbeddingsUnavailableError);
    expect(await usage(t)).toEqual([]);
  });
});
