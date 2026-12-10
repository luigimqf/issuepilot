// Repositório da base de conhecimento (feature 006) contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDbClient,
  identityRepo,
  knowledgeRepo,
  projectsRepo,
  repositoriesRepo,
  type DbClient,
  type NewChunkValues,
  type Tx,
} from "../src/index.js";
import { knowledgeDocumentVersions } from "../src/schema/knowledge.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;

type Tenant = { tenantId: string; userId: string };

async function createTenant(): Promise<Tenant> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const slug = `t-${tenantId.slice(0, 8)}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${tenantId}, ${`Tenant ${slug}`}, ${slug}, ${`org_${tenantId}`})`),
  );
  await client.withTenant(tenantId, (tx) =>
    identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${tenantId}`,
      email: `po-${tenantId.slice(0, 8)}@exemplo.com`,
      name: "Paula PO",
    }),
  );
  return { tenantId, userId };
}

async function project(t: Tenant, name: string) {
  const id = randomUUID();
  await client.withTenant(t.tenantId, (tx) =>
    projectsRepo.insertProject(tx, { id, tenantId: t.tenantId, name }),
  );
  return id;
}

async function repository(t: Tenant, projectId: string, fullName: string) {
  const id = randomUUID();
  await client.withTenant(t.tenantId, (tx) =>
    repositoriesRepo.insertRepository(tx, {
      id,
      tenantId: t.tenantId,
      projectId,
      provider: "github",
      externalId: randomUUID(),
      fullName,
      defaultBranch: "main",
    }),
  );
  return id;
}

const file = (name = "politica-lgpd.pdf") => ({
  fileName: name,
  mimeType: name.endsWith(".pdf") ? "application/pdf" : "text/markdown",
  sizeBytes: 1450,
  sha256: "a".repeat(64),
});

type DocSeed = Partial<{
  title: string;
  docType: "compliance" | "architecture" | "glossary" | "api_docs";
  scopeType: "tenant" | "project" | "repository";
  scopeId: string | null;
}>;

async function createDocument(t: Tenant, seed: DocSeed = {}) {
  return client.withTenant(t.tenantId, (tx) =>
    knowledgeRepo.insertDocument(tx, {
      id: randomUUID(),
      versionId: randomUUID(),
      tenantId: t.tenantId,
      title: seed.title ?? "politica-lgpd.pdf",
      docType: seed.docType ?? "compliance",
      scopeType: seed.scopeType ?? "tenant",
      scopeId: seed.scopeId ?? null,
      uploadedBy: t.userId,
      file: file(seed.title),
    }),
  );
}

/** Vetor unitário com peso só em algumas posições: vetores com as mesmas posições ficam próximos. */
function embedding(...hot: number[]): number[] {
  const vector = new Array<number>(1024).fill(0);
  for (const index of hot) vector[index] = 1;
  return vector;
}

const chunk = (ordinal: number, content: string, vector: number[]): NewChunkValues => ({
  id: randomUUID(),
  ordinal,
  heading: "Seção",
  content,
  embedding: vector,
});

/** Passa a versão por `processing` e a indexa com os trechos dados. */
async function index(t: Tenant, versionId: string, chunks: NewChunkValues[]) {
  return client.withTenant(t.tenantId, async (tx) => {
    const claimed = await knowledgeRepo.claimVersionForIngestion(tx, versionId, new Date(0));
    expect(claimed).not.toBeNull();
    return knowledgeRepo.markVersionIndexed(tx, versionId, chunks);
  });
}

async function addVersion(t: Tenant, documentId: string, name = "politica-lgpd.pdf") {
  return client.withTenant(t.tenantId, (tx) =>
    knowledgeRepo.addDocumentVersion(tx, documentId, {
      versionId: randomUUID(),
      uploadedBy: t.userId,
      file: file(name),
    }),
  );
}

const search = (
  t: Tenant,
  options: Partial<Parameters<typeof knowledgeRepo.searchChunks>[1]> & { embedding: number[] },
) =>
  client.withTenant(t.tenantId, (tx) =>
    knowledgeRepo.searchChunks(tx, {
      scopes: [{ scopeType: "tenant", scopeId: null }],
      limit: 8,
      ...options,
    }),
  );

beforeAll(() => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
});

afterAll(async () => {
  await client.close();
});

describe("knowledgeRepo: escrita", () => {
  it("documento nasce com a versão 1 pendente e a chave do modelo de dados", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    expect(doc).toMatchObject({
      title: "politica-lgpd.pdf",
      docType: "compliance",
      scopeType: "tenant",
      scopeId: null,
      scopeName: null,
      projectId: null,
      currentVersion: 1,
      indexedVersion: null,
      archivedAt: null,
    });
    expect(doc.versions).toHaveLength(1);
    expect(doc.versions[0]).toMatchObject({
      version: 1,
      ingestionStatus: "pending",
      ingestionError: null,
      fileName: "politica-lgpd.pdf",
      mimeType: "application/pdf",
      uploadedBy: t.userId,
      uploadedByName: "Paula PO",
      storageKey: `tenants/${t.tenantId}/knowledge/${doc.id}/1`,
    });
  });

  it("nova versão sobe current_version, pode mudar de formato e vem primeiro no histórico", async () => {
    const t = await createTenant();
    const doc = await createDocument(t, { title: "guia-api.md", docType: "api_docs" });
    const updated = await addVersion(t, doc.id, "guia-api.pdf");
    expect(updated?.currentVersion).toBe(2);
    expect(updated?.versions.map((v) => [v.version, v.mimeType])).toEqual([
      [2, "application/pdf"],
      [1, "text/markdown"],
    ]);
    expect(updated?.versions[0]?.storageKey).toBe(`tenants/${t.tenantId}/knowledge/${doc.id}/2`);
  });

  it("dois envios simultâneos recebem versões diferentes", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    await Promise.all([addVersion(t, doc.id), addVersion(t, doc.id)]);
    const found = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.findDocument(tx, doc.id),
    );
    expect(found?.currentVersion).toBe(3);
    expect(found?.versions.map((v) => v.version)).toEqual([3, 2, 1]);
  });

  it("documento inexistente ou arquivado não recebe versão", async () => {
    const t = await createTenant();
    expect(await addVersion(t, randomUUID())).toBeNull();
    const doc = await createDocument(t);
    await client.withTenant(t.tenantId, (tx) => knowledgeRepo.archiveDocument(tx, doc.id));
    expect(await addVersion(t, doc.id)).toBeNull();
  });

  it("arquivar é idempotente: a segunda chamada não devolve nada", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    const first = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.archiveDocument(tx, doc.id),
    );
    const second = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.archiveDocument(tx, doc.id),
    );
    expect(first?.archivedAt).toBeInstanceOf(Date);
    expect(second).toBeNull();
  });

  it("archiveRepositoryDocuments só toca os documentos daquele repositório", async () => {
    const t = await createTenant();
    const projectId = await project(t, "Pagamentos");
    const payments = await repository(t, projectId, "acme/payments");
    const web = await repository(t, projectId, "acme/web");
    const ofPayments = await createDocument(t, { scopeType: "repository", scopeId: payments });
    const ofWeb = await createDocument(t, { scopeType: "repository", scopeId: web });
    const ofProject = await createDocument(t, { scopeType: "project", scopeId: projectId });
    const ofTenant = await createDocument(t);
    const alreadyArchived = await createDocument(t, { scopeType: "repository", scopeId: payments });
    await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.archiveDocument(tx, alreadyArchived.id),
    );

    const archived = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.archiveRepositoryDocuments(tx, payments),
    );
    expect(archived.map((d) => d.id)).toEqual([ofPayments.id]);
    expect(archived[0]).toMatchObject({ projectId, scopeName: "acme/payments" });

    const still = await client.withTenant(t.tenantId, async (tx) =>
      Promise.all([ofWeb, ofProject, ofTenant].map((d) => knowledgeRepo.findDocument(tx, d.id))),
    );
    expect(still.map((d) => d?.archivedAt)).toEqual([null, null, null]);
  });

  it("documento de outro tenant não é encontrado", async () => {
    const acme = await createTenant();
    const globex = await createTenant();
    const doc = await createDocument(globex);
    expect(
      await client.withTenant(acme.tenantId, (tx) => knowledgeRepo.findDocument(tx, doc.id)),
    ).toBeNull();
  });
});

describe("knowledgeRepo: ingestão", () => {
  it("só versão pendente é reivindicada; a segunda reivindicação devolve nulo", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    const versionId = doc.versions[0]!.id;
    const claim = () =>
      client.withTenant(t.tenantId, (tx) =>
        knowledgeRepo.claimVersionForIngestion(tx, versionId, new Date(0)),
      );
    const first = await claim();
    expect(first?.version.ingestionStatus).toBe("processing");
    expect(first?.version.ingestionAttempts).toBe(1);
    expect(first?.document.id).toBe(doc.id);
    expect(await claim()).toBeNull();
  });

  it("versão em processamento parada além do prazo é retomada", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    const versionId = doc.versions[0]!.id;
    await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.claimVersionForIngestion(tx, versionId, new Date(0)),
    );
    const retaken = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.claimVersionForIngestion(tx, versionId, new Date(Date.now() + 60_000)),
    );
    expect(retaken?.version.ingestionStatus).toBe("processing");
    // Cada vez que a versão é assumida conta: o worker encerra a versão acima do teto do domínio.
    expect(retaken?.version.ingestionAttempts).toBe(2);
  });

  it("indexar grava os trechos, com escopo e tipo do documento, e atualiza indexed_version", async () => {
    const t = await createTenant();
    const projectId = await project(t, "Pagamentos");
    const doc = await createDocument(t, { scopeType: "project", scopeId: projectId });
    const versionId = doc.versions[0]!.id;
    const result = await index(t, versionId, [
      chunk(0, "Nenhum sistema pode logar CPF.", embedding(1)),
      chunk(1, "Pedidos de exclusão em até 15 dias.", embedding(2)),
    ]);
    expect(result).toMatchObject({ superseded: false });
    expect(result?.version.ingestionStatus).toBe("indexed");
    expect(result?.document.indexedVersion).toBe(1);

    const chunks = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.listVersionChunks(tx, versionId),
    );
    expect(chunks.map((c) => [c.ordinal, c.heading, c.content])).toEqual([
      [0, "Seção", "Nenhum sistema pode logar CPF."],
      [1, "Seção", "Pedidos de exclusão em até 15 dias."],
    ]);
    const [row] = await client.withTenant(t.tenantId, (tx) =>
      tx.execute(rawSql`
        select scope_type, scope_id::text, doc_type from knowledge_chunks
        where document_version_id = ${versionId} limit 1`),
    );
    expect(row).toEqual({ scope_type: "project", scope_id: projectId, doc_type: "compliance" });
  });

  it("versão que não está em processamento não é indexada nem falha", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    const versionId = doc.versions[0]!.id;
    const result = await client.withTenant(t.tenantId, async (tx) => ({
      indexed: await knowledgeRepo.markVersionIndexed(tx, versionId, [chunk(0, "x", embedding(1))]),
      failed: await knowledgeRepo.markVersionFailed(tx, versionId, "Falhou."),
    }));
    expect(result).toEqual({ indexed: null, failed: null });
  });

  it("indexar a versão nova apaga os trechos das anteriores", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    const v1 = doc.versions[0]!.id;
    await index(t, v1, [chunk(0, "versão 1", embedding(1))]);
    const updated = await addVersion(t, doc.id);
    const v2 = updated!.versions[0]!.id;
    const result = await index(t, v2, [chunk(0, "versão 2", embedding(1))]);
    expect(result?.document.indexedVersion).toBe(2);
    const [old, current] = await client.withTenant(t.tenantId, async (tx) => [
      await knowledgeRepo.listVersionChunks(tx, v1),
      await knowledgeRepo.listVersionChunks(tx, v2),
    ]);
    expect(old).toEqual([]);
    expect(current!.map((c) => c.content)).toEqual(["versão 2"]);
  });

  it("versão mais antiga indexada depois não rebaixa indexed_version nem grava trechos", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    const v1 = doc.versions[0]!.id;
    const updated = await addVersion(t, doc.id);
    const v2 = updated!.versions[0]!.id;
    await index(t, v2, [chunk(0, "versão 2", embedding(1))]);
    const late = await index(t, v1, [chunk(0, "versão 1", embedding(1))]);
    expect(late).toMatchObject({ superseded: true });
    expect(late?.version.ingestionStatus).toBe("indexed");
    expect(late?.document.indexedVersion).toBe(2);
    const [old, current] = await client.withTenant(t.tenantId, async (tx) => [
      await knowledgeRepo.listVersionChunks(tx, v1),
      await knowledgeRepo.listVersionChunks(tx, v2),
    ]);
    expect(old).toEqual([]);
    expect(current!.map((c) => c.content)).toEqual(["versão 2"]);
  });

  it("falha grava o motivo e mantém a versão indexada anterior na busca", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    await index(t, doc.versions[0]!.id, [chunk(0, "versão 1", embedding(1))]);
    const updated = await addVersion(t, doc.id);
    const v2 = updated!.versions[0]!.id;
    const failed = await client.withTenant(t.tenantId, async (tx) => {
      await knowledgeRepo.claimVersionForIngestion(tx, v2, new Date(0));
      return knowledgeRepo.markVersionFailed(tx, v2, "Não encontramos texto neste PDF.");
    });
    expect(failed?.version).toMatchObject({
      ingestionStatus: "failed",
      ingestionError: "Não encontramos texto neste PDF.",
    });
    expect(failed?.document.indexedVersion).toBe(1);
    const hits = await search(t, { embedding: embedding(1) });
    expect(hits.map((h) => h.version)).toEqual([1]);
  });

  it("markRulesSuggested só marca uma vez", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    const versionId = doc.versions[0]!.id;
    const marks = await client.withTenant(t.tenantId, async (tx) => [
      await knowledgeRepo.markRulesSuggested(tx, versionId),
      await knowledgeRepo.markRulesSuggested(tx, versionId),
    ]);
    expect(marks).toEqual([true, false]);
    const found = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.findVersion(tx, versionId),
    );
    expect(found?.version.rulesSuggestedAt).toBeInstanceOf(Date);
    expect(found?.document.id).toBe(doc.id);
  });

  it("a varredura devolve só ingestão parada e sugestão pendente, de qualquer tenant", async () => {
    const acme = await createTenant();
    const globex = await createTenant();
    const pending = await createDocument(acme);
    const processing = await createDocument(globex);
    const indexedCompliance = await createDocument(acme);
    const indexedGlossary = await createDocument(acme, { docType: "glossary" });
    const suggested = await createDocument(acme);
    const archived = await createDocument(acme);
    const archivedPending = await createDocument(acme);
    await client.withTenant(globex.tenantId, (tx) =>
      knowledgeRepo.claimVersionForIngestion(tx, processing.versions[0]!.id, new Date(0)),
    );
    for (const doc of [indexedCompliance, indexedGlossary, suggested, archived]) {
      await index(acme, doc.versions[0]!.id, [chunk(0, "texto", embedding(1))]);
    }
    await client.withTenant(acme.tenantId, async (tx) => {
      await knowledgeRepo.markRulesSuggested(tx, suggested.versions[0]!.id);
      await knowledgeRepo.archiveDocument(tx, archived.id);
      await knowledgeRepo.archiveDocument(tx, archivedPending.id);
    });

    const future = new Date(Date.now() + 60_000);
    const types = ["compliance", "business_rules", "architecture", "code_guide"];
    const all = await client.listKnowledgeVersionsToSweep({
      pendingBefore: future,
      processingBefore: future,
      suggestBefore: future,
      suggestionDocTypes: types,
    });
    const mine = (versionId: string) => all.filter((entry) => entry.versionId === versionId);
    expect(mine(pending.versions[0]!.id)).toEqual([
      {
        tenantId: acme.tenantId,
        documentId: pending.id,
        versionId: pending.versions[0]!.id,
        kind: "ingest",
      },
    ]);
    expect(mine(processing.versions[0]!.id).map((e) => [e.tenantId, e.kind])).toEqual([
      [globex.tenantId, "ingest"],
    ]);
    expect(mine(indexedCompliance.versions[0]!.id).map((e) => e.kind)).toEqual(["suggest"]);
    expect(mine(indexedGlossary.versions[0]!.id)).toEqual([]);
    expect(mine(suggested.versions[0]!.id)).toEqual([]);
    expect(mine(archived.versions[0]!.id)).toEqual([]);
    // Versão na fila de documento arquivado: o worker não a assume, então a varredura também não a traz.
    expect(mine(archivedPending.versions[0]!.id)).toEqual([]);

    // Dentro do prazo, a ingestão ainda não é considerada parada.
    const past = new Date(Date.now() - 60 * 60_000);
    const recent = await client.listKnowledgeVersionsToSweep({
      pendingBefore: past,
      processingBefore: past,
      suggestBefore: past,
      suggestionDocTypes: types,
    });
    expect(recent.filter((e) => e.versionId === pending.versions[0]!.id)).toEqual([]);
    expect(recent.filter((e) => e.versionId === processing.versions[0]!.id)).toEqual([]);
    // Recém-indexada: a sugestão ainda é do caminho normal (o worker a enfileira depois de indexar).
    expect(recent.filter((e) => e.versionId === indexedCompliance.versions[0]!.id)).toEqual([]);
  });
});

describe("knowledgeRepo: leitura", () => {
  it("lista com filtros, escopo resolvido e sem arquivados", async () => {
    const t = await createTenant();
    const pagamentos = await project(t, "Pagamentos");
    const checkout = await project(t, "Checkout");
    const payments = await repository(t, pagamentos, "acme/payments");
    const tenantDoc = await createDocument(t, { title: "b-politica.pdf" });
    const projectDoc = await createDocument(t, {
      title: "a-arquitetura.md",
      docType: "architecture",
      scopeType: "project",
      scopeId: pagamentos,
    });
    const repoDoc = await createDocument(t, {
      title: "c-guia.md",
      docType: "api_docs",
      scopeType: "repository",
      scopeId: payments,
    });
    const checkoutDoc = await createDocument(t, {
      title: "d-checkout.md",
      scopeType: "project",
      scopeId: checkout,
    });
    const archived = await createDocument(t, { title: "e-antigo.pdf" });
    await client.withTenant(t.tenantId, (tx) => knowledgeRepo.archiveDocument(tx, archived.id));
    await index(t, tenantDoc.versions[0]!.id, [chunk(0, "texto", embedding(1))]);

    const list = (options: Partial<Parameters<typeof knowledgeRepo.listDocuments>[1]> = {}) =>
      client.withTenant(t.tenantId, (tx) =>
        knowledgeRepo.listDocuments(tx, { projectIds: null, page: 1, pageSize: 20, ...options }),
      );
    const titles = async (options: Parameters<typeof list>[0] = {}) =>
      (await list(options)).rows.map((d) => d.title);

    const all = await list();
    expect(all.total).toBe(4);
    expect(all.rows.map((d) => d.title)).toEqual([
      "a-arquitetura.md",
      "b-politica.pdf",
      "c-guia.md",
      "d-checkout.md",
    ]);
    expect(all.rows.map((d) => [d.scopeName, d.projectId])).toEqual([
      ["Pagamentos", pagamentos],
      [null, null],
      ["acme/payments", pagamentos],
      ["Checkout", checkout],
    ]);
    expect(all.rows[1]!.versions[0]).toMatchObject({ version: 1, uploadedByName: "Paula PO" });

    expect(await titles({ ingestionStatus: "indexed" })).toEqual(["b-politica.pdf"]);
    expect(await titles({ ingestionStatus: "pending" })).toHaveLength(3);
    expect(await titles({ scopeType: "project" })).toEqual(["a-arquitetura.md", "d-checkout.md"]);
    expect(await titles({ projectId: pagamentos })).toEqual(["a-arquitetura.md", "c-guia.md"]);
    expect(await titles({ docType: "architecture" })).toEqual(["a-arquitetura.md"]);
    // Visibilidade: quem só enxerga Checkout vê os documentos de tenant e os de Checkout.
    expect(await titles({ projectIds: [checkout] })).toEqual(["b-politica.pdf", "d-checkout.md"]);
    expect(await titles({ projectIds: [] })).toEqual(["b-politica.pdf"]);

    const paged = await list({ page: 2, pageSize: 3 });
    expect(paged.total).toBe(4);
    expect(paged.rows.map((d) => d.title)).toEqual(["d-checkout.md"]);
    expect(projectDoc.id).toBeTruthy();
    expect(repoDoc.id).toBeTruthy();
    expect(checkoutDoc.id).toBeTruthy();
  });

  it("ingestionStatus filtra pela versão mais nova", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    await index(t, doc.versions[0]!.id, [chunk(0, "texto", embedding(1))]);
    await addVersion(t, doc.id);
    const list = (ingestionStatus: "indexed" | "pending") =>
      client.withTenant(t.tenantId, (tx) =>
        knowledgeRepo.listDocuments(tx, {
          projectIds: null,
          page: 1,
          pageSize: 20,
          ingestionStatus,
        }),
      );
    expect((await list("indexed")).total).toBe(0);
    expect((await list("pending")).total).toBe(1);
  });

  // Correção da 006 (commit 4ed854b): `findDocument` lê o documento e as versões em duas consultas. O teste
  // grava, em outra conexão, a indexação do worker exatamente entre as duas leituras.
  it("indexação gravada entre a leitura do documento e a das versões: a leitura sai consistente", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    const versionId = doc.versions[0]!.id;
    let gaps = 0;
    const found = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.findDocument(
        beforeVersionsRead(tx, async () => {
          gaps += 1;
          if (gaps === 1) await index(t, versionId, [chunk(0, "Dados pessoais", embedding(1))]);
        }),
        doc.id,
      ),
    );
    // Sem a releitura, a versão vinha `indexed` com o `indexed_version` de antes (nulo).
    expect(found?.versions[0]).toMatchObject({ version: 1, ingestionStatus: "indexed" });
    expect(found?.indexedVersion).toBe(1);
    expect(gaps).toBe(2);
  });

  it("documento que muda a cada leitura: desiste depois de 3 leituras e devolve a última", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    let gaps = 0;
    const found = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.findDocument(
        beforeVersionsRead(tx, async () => {
          gaps += 1;
          await client.withTenant(t.tenantId, (other) =>
            other.execute(rawSql`
              update knowledge_documents set updated_at = updated_at + interval '1 second'
              where id = ${doc.id}`),
          );
        }),
        doc.id,
      ),
    );
    expect(gaps).toBe(3);
    expect(found?.id).toBe(doc.id);
  });
});

type QueryThen = (ok?: (value: unknown) => unknown, fail?: (error: unknown) => unknown) => unknown;

/**
 * `tx` que roda `gap` antes de cada consulta a `knowledge_document_versions`: simula o worker gravando entre
 * as consultas de uma leitura (a gravação de `gap` é feita em outra conexão e já está confirmada quando a
 * consulta das versões roda).
 */
function beforeVersionsRead(tx: Tx, gap: () => Promise<void>): Tx {
  return new Proxy(tx, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (prop !== "select") return value.bind(target);
      return (...args: unknown[]) => {
        const builder = value.apply(target, args) as { from: (...a: unknown[]) => unknown };
        const from = builder.from.bind(builder);
        builder.from = (table: unknown, ...rest: unknown[]) => {
          const query = from(table, ...rest) as { then: QueryThen };
          if (table === knowledgeDocumentVersions) {
            const then = query.then.bind(query);
            query.then = (ok, fail) => gap().then(() => then(ok, fail), fail);
          }
          return query;
        };
        return builder;
      };
    },
  });
}

describe("knowledgeRepo: busca", () => {
  it("ordena por similaridade e devolve a citação", async () => {
    const t = await createTenant();
    const doc = await createDocument(t);
    await index(t, doc.versions[0]!.id, [
      chunk(0, "retenção de dados", embedding(5, 6)),
      chunk(1, "nenhum sistema pode logar CPF", embedding(1, 2)),
      chunk(2, "acesso com auditoria", embedding(1, 9)),
    ]);
    const hits = await search(t, { embedding: embedding(1, 2) });
    expect(hits.map((h) => h.content)).toEqual([
      "nenhum sistema pode logar CPF",
      "acesso com auditoria",
      "retenção de dados",
    ]);
    expect(hits[0]).toMatchObject({
      documentId: doc.id,
      documentVersionId: doc.versions[0]!.id,
      title: "politica-lgpd.pdf",
      version: 1,
      heading: "Seção",
    });
    expect(hits[0]!.score).toBeCloseTo(1, 5);
    expect(hits[1]!.score).toBeCloseTo(0.5, 5);
    expect(hits[2]!.score).toBeCloseTo(0, 5);
  });

  it("respeita escopos, tipos e limite", async () => {
    const t = await createTenant();
    const pagamentos = await project(t, "Pagamentos");
    const checkout = await project(t, "Checkout");
    const payments = await repository(t, pagamentos, "acme/payments");
    const seed = async (title: string, seedOptions: DocSeed) => {
      const doc = await createDocument(t, { title, ...seedOptions });
      await index(t, doc.versions[0]!.id, [chunk(0, title, embedding(1))]);
    };
    await seed("tenant.md", {});
    await seed("pagamentos.md", {
      scopeType: "project",
      scopeId: pagamentos,
      docType: "architecture",
    });
    await seed("checkout.md", { scopeType: "project", scopeId: checkout });
    await seed("payments.md", { scopeType: "repository", scopeId: payments, docType: "api_docs" });

    const titles = async (options: Partial<Parameters<typeof knowledgeRepo.searchChunks>[1]>) =>
      (await search(t, { embedding: embedding(1), ...options })).map((h) => h.title).sort();

    expect(await titles({})).toEqual(["tenant.md"]);
    const forPayments = [
      { scopeType: "tenant" as const, scopeId: null },
      { scopeType: "project" as const, scopeId: pagamentos },
      { scopeType: "repository" as const, scopeId: payments },
    ];
    expect(await titles({ scopes: forPayments })).toEqual([
      "pagamentos.md",
      "payments.md",
      "tenant.md",
    ]);
    expect(await titles({ scopes: forPayments, docTypes: ["architecture", "api_docs"] })).toEqual([
      "pagamentos.md",
      "payments.md",
    ]);
    expect(await titles({ scopes: forPayments, limit: 2 })).toHaveLength(2);
  });

  it("só a versão indexada mais recente; documento arquivado fica fora", async () => {
    const t = await createTenant();
    const doc = await createDocument(t, { title: "guia-api.md", docType: "api_docs" });
    await index(t, doc.versions[0]!.id, [chunk(0, "paginação por página", embedding(1))]);
    const updated = await addVersion(t, doc.id, "guia-api.md");
    // Com a v2 ainda na fila, a v1 continua respondendo.
    expect((await search(t, { embedding: embedding(1) })).map((h) => h.version)).toEqual([1]);
    await index(t, updated!.versions[0]!.id, [chunk(0, "paginação por cursor", embedding(1))]);
    const hits = await search(t, { embedding: embedding(1) });
    expect(hits.map((h) => [h.version, h.content])).toEqual([[2, "paginação por cursor"]]);

    await client.withTenant(t.tenantId, (tx) => knowledgeRepo.archiveDocument(tx, doc.id));
    expect(await search(t, { embedding: embedding(1) })).toEqual([]);
  });

  it("tenant pequeno entre muitos trechos de outro tenant ainda recebe `limit` resultados", async () => {
    const acme = await createTenant();
    const globex = await createTenant();
    const big = await createDocument(globex);
    await index(
      globex,
      big.versions[0]!.id,
      // Mais próximos da consulta que os de Acme: o índice os encontra primeiro, e o RLS os descarta.
      Array.from({ length: 300 }, (_, i) => chunk(i, `globex ${i}`, embedding(1, 2))),
    );
    const small = await createDocument(acme);
    await index(
      acme,
      small.versions[0]!.id,
      Array.from({ length: 5 }, (_, i) => chunk(i, `acme ${i}`, embedding(1, 100 + i))),
    );
    const hits = await search(acme, { embedding: embedding(1, 2), limit: 5 });
    expect(hits).toHaveLength(5);
    expect(hits.every((h) => h.content.startsWith("acme"))).toBe(true);
  });
});
