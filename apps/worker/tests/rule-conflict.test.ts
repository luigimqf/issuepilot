// Feature 011 (ADR-0014): o job `rule_conflict.check` na fila `conflicts` e o `issue.context` na fila
// `workflow`, como o worker os registra. O julgamento em si é testado em `packages/rules`.
import {
  FAKE_AI_FEEDBACK_CONFLICTS,
  FAKE_AI_SPEC_CONFLICTS,
  FakeFeedbackConflictJudge,
  FakeSpecConflictJudge,
} from "@issue-pilot/ai";
import { FakeEmbedder } from "@issue-pilot/ai/embeddings";
import {
  aiUsageRepo,
  createDbClient,
  knowledgeRepo,
  repositoriesRepo,
  rulesRepo,
  specsRepo,
  type DbClient,
} from "@issue-pilot/db";
import {
  CONFLICTS_QUEUE,
  ISSUE_CONTEXT_JOB,
  RULE_CONFLICT_JOB,
  WORKFLOW_QUEUE,
} from "@issue-pilot/domain";
import { createIntegrationProviders, type IntegrationProviders } from "@issue-pilot/integrations";
import type { Job } from "bullmq";
import { uuidv7 } from "uuidv7";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createQueues, type WorkerDeps } from "../src/queues.js";
import {
  seedWorkflowIssue,
  seedWorkflowTenant,
  testVault,
  trackerIssue,
  type SeedContext,
  type WorkflowTenant,
} from "./workflow-helpers.js";

let db: DbClient;
let providers: IntegrationProviders;
let ctx: SeedContext;

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 3 });
  providers = createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" });
  ctx = { db, providers, vault: testVault() };
});
afterAll(() => db.close());
afterEach(() => vi.restoreAllMocks());

const LOGS = FAKE_AI_SPEC_CONFLICTS[0]!;
const CONFLICTING = `## Design técnico\nPara depurar, ${LOGS.phrase} do cliente nos logs.`;

function setup(options: { cacheTtlSeconds?: number } = {}) {
  const judge = new FakeSpecConflictJudge();
  const feedbackJudge = new FakeFeedbackConflictJudge();
  const store = new Map<string, { value: string; ttl: number }>();
  const deps = {
    ...ctx,
    specConflict: judge,
    feedbackConflict: feedbackJudge,
    embedder: new FakeEmbedder(),
    ruleConflictCache: {
      get: async (key: string) => store.get(key)?.value ?? null,
      set: async (key: string, value: string, ttl: number) => {
        store.set(key, { value, ttl });
      },
    },
    ruleConflictCacheTtlSeconds: options.cacheTtlSeconds,
  } as unknown as WorkerDeps;
  const queues = createQueues(deps);
  const run = (queue: string, name: string, data: unknown) =>
    queues.find((q) => q.name === queue)!.processor({ name, data } as Job);
  return { judge, feedbackJudge, store, queues, run };
}

async function repositoryOf(t: WorkflowTenant): Promise<string> {
  const id = uuidv7();
  await db.withTenant(t.tenantId, (tx) =>
    repositoriesRepo.insertRepository(tx, {
      id,
      tenantId: t.tenantId,
      projectId: t.projectId,
      provider: "github",
      externalId: uuidv7(),
      fullName: "acme/payments",
      defaultBranch: "main",
    }),
  );
  return id;
}

const createRule = (t: WorkflowTenant, title: string) =>
  db.withTenant(t.tenantId, (tx) =>
    rulesRepo.insertRule(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: t.tenantId,
      scopeType: "tenant",
      scopeId: null,
      title,
      description: "Descrição.",
      category: "compliance",
      severity: "blocker",
      createdBy: t.userId,
    }),
  );

describe("fila conflicts", () => {
  it("é uma fila própria, com concorrência para pedidos simultâneos e sem job agendado", () => {
    const { queues } = setup();
    const queue = queues.find((q) => q.name === CONFLICTS_QUEUE);
    expect(queue).toBeDefined();
    expect(queue!.concurrency).toBe(4);
    expect(queue!.schedulers ?? []).toEqual([]);
  });

  it("rule_conflict.check julga, grava o consumo e reaproveita o veredito pelo cache do worker", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_generating");
    const repositoryId = await repositoryOf(t);
    const rule = await createRule(t, LOGS.ruleTitle);
    const { run, judge, store } = setup({ cacheTtlSeconds: 600 });
    const data = {
      tenantId: t.tenantId,
      issueId: issue.id,
      repositoryId,
      subject: "spec",
      text: CONFLICTING,
    };
    const first = await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, data);
    expect(first).toEqual({
      status: "ok",
      conflicts: [
        {
          ruleVersionId: rule.currentVersionId,
          ruleTitle: LOGS.ruleTitle,
          ruleVersion: 1,
          severity: "blocker",
          explanation: LOGS.explanation,
        },
      ],
    });
    expect(await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, data)).toEqual(first);
    expect(judge.calls).toHaveLength(1);
    expect([...store.values()].map((entry) => entry.ttl)).toEqual([600]);
    const usage = await db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));
    expect(usage).toEqual([
      expect.objectContaining({ operation: "rule_conflict_check", issueId: issue.id }),
    ]);
  });

  it("job com o prazo vencido (a API já desistiu de esperar) termina como unavailable, sem chamar a IA nem gravar consumo", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_generating");
    const repositoryId = await repositoryOf(t);
    await createRule(t, LOGS.ruleTitle);
    const { run, judge } = setup();
    const data = {
      tenantId: t.tenantId,
      issueId: issue.id,
      repositoryId,
      subject: "spec",
      text: CONFLICTING,
    };
    expect(
      await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, { ...data, expiresAt: Date.now() - 1 }),
    ).toEqual({ status: "unavailable" });
    expect(judge.calls).toHaveLength(0);
    expect(await db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx))).toEqual([]);
    // Dentro do prazo, julga normalmente.
    const fresh = await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, {
      ...data,
      expiresAt: Date.now() + 60_000,
    });
    expect(fresh).toMatchObject({ status: "ok" });
    expect(judge.calls).toHaveLength(1);
  });

  it.each([
    null,
    "x",
    {},
    { tenantId: "t", issueId: "i", repositoryId: "r", subject: "spec", text: "x" },
    { tenantId: uuidv7(), issueId: uuidv7(), repositoryId: uuidv7(), subject: "outro", text: "x" },
    { tenantId: uuidv7(), issueId: uuidv7(), repositoryId: uuidv7(), subject: "spec", text: "" },
    { tenantId: uuidv7(), issueId: uuidv7(), repositoryId: uuidv7(), subject: "spec", text: 7 },
    {
      tenantId: uuidv7(),
      issueId: uuidv7(),
      repositoryId: uuidv7(),
      subject: "spec",
      text: "x",
      expiresAt: "amanhã",
    },
  ])("dados inválidos (%j) terminam como unavailable, sem julgar", async (data) => {
    const { run, judge } = setup();
    expect(await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, data)).toEqual({ status: "unavailable" });
    expect(judge.calls).toHaveLength(0);
  });

  it("o log do job não traz o texto julgado nem a explicação", async () => {
    const lines: string[] = [];
    const capture = (chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_generating");
    const repositoryId = await repositoryOf(t);
    await createRule(t, LOGS.ruleTitle);
    const { run } = setup();
    await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, {
      tenantId: t.tenantId,
      issueId: issue.id,
      repositoryId,
      subject: "spec",
      text: CONFLICTING,
    });
    const output = lines.join("\n");
    expect(output).toContain("validação de conflito");
    expect(output).not.toContain("depurar");
    expect(output).not.toContain(LOGS.explanation);
  });
});

describe("fila workflow", () => {
  it("issue.context devolve a descrição da tarefa lida no Jira", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready");
    trackerIssue(ctx, t, issue.externalKey).description = "## Contexto\n\nPagar com Pix.";
    const { run } = setup();
    expect(
      await run(WORKFLOW_QUEUE, ISSUE_CONTEXT_JOB, { tenantId: t.tenantId, issueId: issue.id }),
    ).toEqual({ status: "ok", description: "## Contexto\n\nPagar com Pix.", comments: [] });
  });
});

/** Documento de tenant com a versão 1 indexada e um trecho (embedding do embedder fake). */
async function indexedDocument(t: WorkflowTenant, title: string, content: string) {
  const [documentId, versionId] = [uuidv7(), uuidv7()];
  const { embeddings } = await new FakeEmbedder().embed([content], "document");
  await db.withTenant(t.tenantId, async (tx) => {
    await knowledgeRepo.insertDocument(tx, {
      id: documentId,
      versionId,
      tenantId: t.tenantId,
      title,
      docType: "compliance",
      scopeType: "tenant",
      scopeId: null,
      uploadedBy: t.userId,
      file: { fileName: title, mimeType: "application/pdf", sizeBytes: 10, sha256: "a".repeat(64) },
    });
    await knowledgeRepo.claimVersionForIngestion(tx, versionId, new Date());
    await knowledgeRepo.markVersionIndexed(tx, versionId, [
      { id: uuidv7(), ordinal: 0, heading: null, content, embedding: embeddings[0]! },
    ]);
  });
  return { documentId, versionId };
}

const saveSpec = (t: WorkflowTenant, issueId: string, repositoryId: string) =>
  db.withTenant(t.tenantId, (tx) =>
    specsRepo.insertSpecVersion(tx, {
      specId: uuidv7(),
      versionId: uuidv7(),
      tenantId: t.tenantId,
      issueId,
      baseVersion: 0,
      repositoryId,
      contentMd: "# Spec",
      planJson: {},
      contentSha256: "a".repeat(64),
      acceptanceCriteria: [
        { code: "AC-1", text: "O cliente gera um QR Code Pix no checkout." },
        { code: "AC-2", text: "o usuário recebe e-mail de confirmação" },
      ],
      sources: { ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc" },
      createdBy: t.userId,
      addedTasks: [],
      invalidatedCodes: [],
    }),
  );

describe("rule_conflict.check com subject feedback (feature 012)", () => {
  const KNOWN = FAKE_AI_FEEDBACK_CONFLICTS;

  it("julga o feedback contra regras, trechos da base e critérios da spec, com o juiz do feedback", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_review");
    const repositoryId = await repositoryOf(t);
    const rule = await createRule(t, KNOWN.rules[0]!.ruleTitle);
    await saveSpec(t, issue.id, repositoryId);
    const doc = await indexedDocument(
      t,
      "politica-lgpd.pdf",
      "É proibido enviar CPF ou outros dados pessoais de clientes a terceiros ou a um serviço externo.",
    );
    const { run, judge, feedbackJudge } = setup();
    const data = { tenantId: t.tenantId, issueId: issue.id, repositoryId, subject: "feedback" };

    const blocked = await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, {
      ...data,
      text: "logar o CPF do cliente para depurar",
    });
    expect(blocked).toMatchObject({
      status: "ok",
      conflicts: [{ ruleVersionId: rule.currentVersionId, ruleVersion: 1, severity: "blocker" }],
      documentConflicts: [],
      scopeChange: { detected: false },
    });
    // O trecho da base e os critérios chegaram ao juiz.
    expect(feedbackJudge.calls[0]!.chunks.map((chunk) => chunk.documentTitle)).toEqual([
      "politica-lgpd.pdf",
    ]);
    expect(feedbackJudge.calls[0]!.acceptanceCriteria.map((c) => c.code)).toEqual(["AC-1", "AC-2"]);

    const sent = await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, {
      ...data,
      text: "enviar o CPF do cliente para um serviço externo de antifraude",
    });
    expect(sent).toMatchObject({
      status: "ok",
      conflicts: [],
      documentConflicts: [
        {
          documentId: doc.documentId,
          documentVersionId: doc.versionId,
          title: "politica-lgpd.pdf",
          version: 1,
          explanation: KNOWN.document.explanation,
        },
      ],
    });

    const scope = await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, {
      ...data,
      text: "não precisa mandar e-mail de confirmação",
    });
    expect(scope).toMatchObject({
      status: "ok",
      scopeChange: { detected: true, affectedAcceptanceCriteria: ["AC-2"] },
    });

    // O juiz da spec não é usado, e o consumo tem o julgamento (com a tarefa) e o embedding da consulta.
    expect(judge.calls).toHaveLength(0);
    const usage = await db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));
    const operations = usage.map((row) => row.operation);
    expect(operations.filter((op) => op === "rule_conflict_check")).toHaveLength(3);
    expect(operations.filter((op) => op === "embedding")).toHaveLength(3);
    expect(
      usage.filter((row) => row.operation === "rule_conflict_check").map((row) => row.issueId),
    ).toEqual([issue.id, issue.id, issue.id]);
  });

  it("a spec continua julgada só contra regras, sem busca na base", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_generating");
    const repositoryId = await repositoryOf(t);
    await createRule(t, LOGS.ruleTitle);
    const { run, judge, feedbackJudge } = setup();
    const result = await run(CONFLICTS_QUEUE, RULE_CONFLICT_JOB, {
      tenantId: t.tenantId,
      issueId: issue.id,
      repositoryId,
      subject: "spec",
      text: CONFLICTING,
    });
    expect(result).toMatchObject({ status: "ok", conflicts: [{ ruleTitle: LOGS.ruleTitle }] });
    expect(result).not.toHaveProperty("scopeChange");
    expect(judge.calls).toHaveLength(1);
    expect(feedbackJudge.calls).toHaveLength(0);
    const usage = await db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));
    expect(usage.map((row) => row.operation)).toEqual(["rule_conflict_check"]);
  });
});
