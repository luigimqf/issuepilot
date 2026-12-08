// T31 (feature 006): fila `knowledge` do worker: ingestão, sugestão de regras e varredura.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FakeRuleSuggester } from "@issue-pilot/ai";
import {
  createDbClient,
  enterTenant,
  identityRepo,
  knowledgeRepo,
  rulesRepo,
  type DbClient,
  type KnowledgeDocumentView,
} from "@issue-pilot/db";
import {
  KNOWLEDGE_INGEST_JOB,
  KNOWLEDGE_INGESTION_SWEEP_JOB,
  KNOWLEDGE_QUEUE,
  KNOWLEDGE_RULES_SUGGEST_JOB,
  type KnowledgeIngestJobData,
  type KnowledgeRulesSuggestJobData,
} from "@issue-pilot/domain";
import {
  EmbeddingsUnavailableError,
  FakeEmbedder,
  FileSystemDocumentStorage,
} from "@issue-pilot/knowledge";
import type { Job } from "bullmq";
import { uuidv7 } from "uuidv7";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sweepKnowledgeIngestion } from "../src/knowledge/ingestion.js";
import { createQueues, type WorkerDeps } from "../src/queues.js";

let db: DbClient;
let storage: FileSystemDocumentStorage;
beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 3 });
  storage = new FileSystemDocumentStorage(mkdtempSync(join(tmpdir(), "ip-worker-")));
});
afterAll(async () => {
  await db.close();
});
afterEach(() => vi.restoreAllMocks());

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(resolve(import.meta.dirname, "../../../tests/fixtures/knowledge", name)),
  );

type Tenant = { tenantId: string; userId: string };

async function createTenant(): Promise<Tenant> {
  const tenantId = uuidv7();
  const userId = uuidv7();
  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: tenantId,
      name: "Worker",
      slug: `worker-${tenantId.slice(-12)}`,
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

async function upload(
  t: Tenant,
  fileName: string,
  docType: "compliance" | "api_docs" = "compliance",
): Promise<KnowledgeDocumentView> {
  const bytes = fixture(fileName);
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

const ingestJob = (t: Tenant, doc: KnowledgeDocumentView): KnowledgeIngestJobData => ({
  tenantId: t.tenantId,
  documentId: doc.id,
  versionId: doc.versions[0]!.id,
});

/** Dependências da fila `knowledge`; as demais (integrações, regras) não são usadas por ela. */
function knowledgeQueue(options: { embedder?: FakeEmbedder; suggester?: FakeRuleSuggester } = {}) {
  const ingests: KnowledgeIngestJobData[] = [];
  const suggests: KnowledgeRulesSuggestJobData[] = [];
  const deps = {
    db,
    storage,
    embedder: options.embedder ?? new FakeEmbedder(),
    ruleSuggester: options.suggester ?? new FakeRuleSuggester(),
    enqueueKnowledgeIngest: async (job: KnowledgeIngestJobData) => {
      ingests.push(job);
    },
    enqueueKnowledgeRulesSuggest: async (job: KnowledgeRulesSuggestJobData) => {
      suggests.push(job);
    },
  } as unknown as WorkerDeps;
  const queue = createQueues(deps).find((q) => q.name === KNOWLEDGE_QUEUE)!;
  const run = (
    name: string,
    data: unknown = {},
    attempt: { attemptsMade?: number; attempts?: number } = {},
  ) =>
    queue.processor({
      name,
      data,
      attemptsMade: attempt.attemptsMade ?? 0,
      opts: { attempts: attempt.attempts ?? 3 },
    } as Job);
  return { queue, run, deps, ingests, suggests };
}

const reload = (t: Tenant, documentId: string) =>
  db.withTenant(t.tenantId, async (tx) => (await knowledgeRepo.findDocument(tx, documentId))!);
const rulesOf = async (t: Tenant) =>
  (
    await db.withTenant(t.tenantId, (tx) =>
      rulesRepo.listRules(tx, { projectIds: null, page: 1, pageSize: 100 }),
    )
  ).rows;

describe("fila knowledge", () => {
  it("tem a varredura agendada a cada 10 minutos", () => {
    const { queue } = knowledgeQueue();
    expect(queue.schedulers).toEqual([
      {
        id: KNOWLEDGE_INGESTION_SWEEP_JOB,
        pattern: "*/10 * * * *",
        jobName: KNOWLEDGE_INGESTION_SWEEP_JOB,
      },
    ]);
  });

  it("knowledge.ingest indexa e enfileira a sugestão para tipo elegível", async () => {
    const t = await createTenant();
    const doc = await upload(t, "politica-lgpd.pdf");
    const { run, suggests } = knowledgeQueue();
    const result = await run(KNOWLEDGE_INGEST_JOB, ingestJob(t, doc));
    expect(result).toMatchObject({ status: "indexed", suggestRules: true });
    expect((await reload(t, doc.id)).versions[0]!.ingestionStatus).toBe("indexed");
    expect(suggests).toEqual([{ tenantId: t.tenantId, versionId: doc.versions[0]!.id }]);
  });

  it("tipo fora da lista indexa sem enfileirar a sugestão", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", "api_docs");
    const { run, suggests } = knowledgeQueue();
    await run(KNOWLEDGE_INGEST_JOB, ingestJob(t, doc));
    expect((await reload(t, doc.id)).indexedVersion).toBe(1);
    expect(suggests).toEqual([]);
  });

  it("falha ao enfileirar a sugestão não derruba a ingestão (a varredura cobre)", async () => {
    const t = await createTenant();
    const doc = await upload(t, "politica-lgpd.pdf");
    const { queue } = knowledgeQueue();
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const deps = {
      db,
      storage,
      embedder: new FakeEmbedder(),
      ruleSuggester: new FakeRuleSuggester(),
      enqueueKnowledgeIngest: async () => {},
      enqueueKnowledgeRulesSuggest: async () => {
        throw new Error("redis://usuario:senha-secreta@redis fora");
      },
    } as unknown as WorkerDeps;
    const failing = createQueues(deps).find((q) => q.name === KNOWLEDGE_QUEUE)!;
    const result = await failing.processor({
      name: KNOWLEDGE_INGEST_JOB,
      data: ingestJob(t, doc),
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as Job);
    expect(result).toMatchObject({ status: "indexed" });
    expect(stderr.mock.calls.map((c) => String(c[0])).join("")).not.toContain("senha-secreta");
    expect(queue.name).toBe(KNOWLEDGE_QUEUE);
  });

  it("falha passageira sobe nas primeiras tentativas e vira Falhou na última", async () => {
    const t = await createTenant();
    const doc = await upload(t, "guia-api.md", "api_docs");
    const embedder = new FakeEmbedder();
    const { run } = knowledgeQueue({ embedder });

    embedder.failNext(new EmbeddingsUnavailableError("fora"));
    await expect(
      run(KNOWLEDGE_INGEST_JOB, ingestJob(t, doc), { attemptsMade: 0 }),
    ).rejects.toThrow();
    expect((await reload(t, doc.id)).versions[0]!.ingestionStatus).toBe("pending");

    embedder.failNext(new EmbeddingsUnavailableError("fora"));
    const last = await run(KNOWLEDGE_INGEST_JOB, ingestJob(t, doc), { attemptsMade: 2 });
    expect(last).toEqual({ status: "failed", reason: "unavailable" });
    expect((await reload(t, doc.id)).versions[0]).toMatchObject({
      ingestionStatus: "failed",
      ingestionError: "Não foi possível indexar o documento. Envie o arquivo de novo.",
    });
  });

  it("knowledge.rules.suggest grava as regras sugeridas", async () => {
    const t = await createTenant();
    const doc = await upload(t, "politica-lgpd.pdf");
    const { run, suggests } = knowledgeQueue();
    await run(KNOWLEDGE_INGEST_JOB, ingestJob(t, doc));
    const result = await run(KNOWLEDGE_RULES_SUGGEST_JOB, suggests[0]);
    expect(result).toEqual({ status: "suggested", rules: 1 });
    const rules = await rulesOf(t);
    expect(rules.map((r) => [r.title, r.status])).toEqual([
      ["Nunca registrar dados pessoais em logs", "suggested"],
    ]);
    expect(rules[0]!.sourceDocument).toMatchObject({ title: "politica-lgpd.pdf", version: 1 });
  });

  it("jobs com dados inválidos são recusados; job desconhecido só é logado", async () => {
    const { run } = knowledgeQueue();
    await expect(run(KNOWLEDGE_INGEST_JOB, { tenantId: "x" })).rejects.toThrow("dados inválidos");
    await expect(run(KNOWLEDGE_RULES_SUGGEST_JOB, { versionId: uuidv7() })).rejects.toThrow(
      "dados inválidos",
    );
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(run("knowledge.outro")).resolves.toBeUndefined();
    expect(String(stderr.mock.calls[0]?.[0])).toContain("job desconhecido");
  });

  it("a varredura reenfileira ingestão parada e sugestão pendente, e nada além disso", async () => {
    const t = await createTenant();
    const pendingA = await upload(t, "guia-api.md", "api_docs");
    const pendingB = await upload(t, "guia-api.md", "api_docs");
    const indexedEligible = await upload(t, "politica-lgpd.pdf");
    const indexedOther = await upload(t, "guia-api.md", "api_docs");
    const { run, deps, ingests, suggests } = knowledgeQueue();
    await run(KNOWLEDGE_INGEST_JOB, ingestJob(t, indexedEligible));
    await run(KNOWLEDGE_INGEST_JOB, ingestJob(t, indexedOther));
    suggests.length = 0;
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    // O banco de teste guarda dados de outras execuções: confere só as versões deste tenant.
    const mine = <T extends { tenantId: string }>(jobs: T[]) =>
      jobs.filter((job) => job.tenantId === t.tenantId);

    // Agora: as versões na fila acabaram de ser enviadas e a indexada acabou de passar pelo caminho normal
    // (dentro dos prazos): nada é reenfileirado.
    const summary = await run(KNOWLEDGE_INGESTION_SWEEP_JOB);
    expect(summary).toMatchObject({ ingest: expect.any(Number), suggest: expect.any(Number) });
    expect(mine(ingests)).toEqual([]);
    expect(mine(suggests)).toEqual([]);

    // Dez minutos depois: as duas versões paradas na fila entram; a sugestão ainda não.
    ingests.length = 0;
    suggests.length = 0;
    await sweepKnowledgeIngestion(deps, new Date(Date.now() + 10 * 60_000));
    expect(
      mine(ingests)
        .map((job) => job.versionId)
        .sort(),
    ).toEqual([pendingA.versions[0]!.id, pendingB.versions[0]!.id].sort());
    expect(mine(ingests)[0]).toMatchObject({
      tenantId: t.tenantId,
      documentId: expect.any(String),
    });
    expect(mine(suggests)).toEqual([]);

    // Dezesseis minutos depois: a versão indexada de tipo elegível ainda sem sugestão entra; a outra, não.
    suggests.length = 0;
    await sweepKnowledgeIngestion(deps, new Date(Date.now() + 16 * 60_000));
    expect(mine(suggests)).toEqual([
      { tenantId: t.tenantId, versionId: indexedEligible.versions[0]!.id },
    ]);
  });
});
