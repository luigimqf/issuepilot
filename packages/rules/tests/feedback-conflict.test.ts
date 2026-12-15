// Validação de um feedback (feature 012; ADR-0014) contra Postgres real, com o juiz fake e a busca na base de
// conhecimento simulada (o worker injeta a de `@issue-pilot/knowledge`).
import {
  AiOutputError,
  FAKE_AI_FEEDBACK_CONFLICTS,
  FakeFeedbackConflictJudge,
  SPEC_CONFLICT_MAX_RULES,
} from "@issue-pilot/ai";
import { EmbeddingsUnavailableError } from "@issue-pilot/ai/embeddings";
import {
  aiUsageRepo,
  createDbClient,
  enterTenant,
  identityRepo,
  issuesRepo,
  projectsRepo,
  repositoriesRepo,
  rulesRepo,
  specsRepo,
  type DbClient,
  type KnowledgeChunkHit,
  type RuleView,
} from "@issue-pilot/db";
import { FEEDBACK_CONFLICT_LIMITS, SECRET_PLACEHOLDER } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkFeedbackConflict,
  type FeedbackConflictDeps,
  type RuleConflictCache,
} from "../src/index.js";

let db: DbClient;
beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await db.close();
});

const KNOWN = FAKE_AI_FEEDBACK_CONFLICTS;
const LOGS = KNOWN.rules[0]!;
const BLOCKED = `${LOGS.phrase} do cliente para depurar`;
const SEND = "enviar o CPF do cliente para um serviço externo de antifraude";
const SCOPE = "não precisa mandar e-mail de confirmação";

interface Fixture {
  tenantId: string;
  userId: string;
  projectId: string;
  repositoryId: string;
  issueId: string;
}

let seq = 0;

async function createFixture(): Promise<Fixture> {
  const f: Fixture = {
    tenantId: uuidv7(),
    userId: uuidv7(),
    projectId: uuidv7(),
    repositoryId: uuidv7(),
    issueId: uuidv7(),
  };
  seq += 1;
  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: f.tenantId,
      name: "Feedback",
      slug: `feedback-${f.tenantId.slice(-12)}`,
      workosOrganizationId: `org_${f.tenantId}`,
    });
    await enterTenant(tx, f.tenantId);
    await identityRepo.insertUser(tx, {
      id: f.userId,
      tenantId: f.tenantId,
      workosUserId: `user_${f.userId}`,
      email: `dev@${f.tenantId}.test`,
      name: "Dev",
    });
    await projectsRepo.insertProject(tx, {
      id: f.projectId,
      tenantId: f.tenantId,
      name: "Pagamentos",
    });
    await repositoriesRepo.insertRepository(tx, {
      id: f.repositoryId,
      tenantId: f.tenantId,
      projectId: f.projectId,
      provider: "github",
      externalId: uuidv7(),
      fullName: "acme/payments",
      defaultBranch: "main",
    });
    await issuesRepo.insertIssue(tx, {
      id: f.issueId,
      tenantId: f.tenantId,
      projectId: f.projectId,
      externalProvider: "jira",
      externalId: f.issueId,
      externalKey: `PAG-${seq}`,
      externalUrl: `https://acme.atlassian.net/browse/PAG-${seq}`,
      title: "Pagar com Pix",
      issueType: "feature",
      state: "spec_review",
    });
  });
  return f;
}

function createRule(
  f: Fixture,
  title: string,
  severity: "blocker" | "warning" | "info" = "blocker",
): Promise<RuleView> {
  return db.withTenant(f.tenantId, (tx) =>
    rulesRepo.insertRule(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: f.tenantId,
      scopeType: "tenant",
      scopeId: null,
      title,
      description: "Descrição.",
      category: "compliance",
      severity,
      createdBy: f.userId,
    }),
  );
}

const CRITERIA = [
  { code: "AC-1", text: "O cliente gera um QR Code Pix no checkout." },
  { code: "AC-2", text: "o usuário recebe e-mail de confirmação" },
];

/** Grava a próxima versão da spec da tarefa, com os critérios dados. */
async function saveSpec(f: Fixture, baseVersion: number, criteria = CRITERIA) {
  await db.withTenant(f.tenantId, (tx) =>
    specsRepo.insertSpecVersion(tx, {
      specId: uuidv7(),
      versionId: uuidv7(),
      tenantId: f.tenantId,
      issueId: f.issueId,
      baseVersion,
      repositoryId: f.repositoryId,
      contentMd: "# Spec",
      planJson: {},
      contentSha256: "a".repeat(64),
      acceptanceCriteria: criteria,
      sources: { ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc" },
      createdBy: f.userId,
      addedTasks: [],
      invalidatedCodes: [],
    }),
  );
}

const hit = (overrides: Partial<KnowledgeChunkHit> = {}): KnowledgeChunkHit => ({
  content: "É proibido enviar CPF ou outros dados pessoais de clientes a terceiros.",
  heading: null,
  score: 0.9,
  documentId: "0190a000-0000-7000-8000-000000000001",
  documentVersionId: "0190a000-0000-7000-8000-000000000002",
  title: "politica-lgpd.pdf",
  version: 2,
  ...overrides,
});

type SearchInput = Parameters<NonNullable<FeedbackConflictDeps["searchChunks"]>>[0];

function searchStub(hits: KnowledgeChunkHit[] | Error = []) {
  const calls: SearchInput[] = [];
  const searchChunks = async (input: SearchInput) => {
    calls.push(input);
    if (hits instanceof Error) throw hits;
    return hits;
  };
  return { searchChunks, calls };
}

function memoryCache() {
  const store = new Map<string, string>();
  const cache: RuleConflictCache = {
    get: async (key) => store.get(key) ?? null,
    set: async (key, value) => {
      store.set(key, value);
    },
  };
  return { cache, store };
}

const job = (f: Fixture, text: string) => ({
  tenantId: f.tenantId,
  issueId: f.issueId,
  repositoryId: f.repositoryId,
  subject: "feedback" as const,
  text,
});

const usageOf = (f: Fixture) => db.withTenant(f.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));
const NO_SCOPE = { detected: false, affectedAcceptanceCriteria: [], explanation: null };

describe("checkFeedbackConflict", () => {
  it("regra ferida: título, versão e severidade, com o consumo gravado na tarefa", async () => {
    const f = await createFixture();
    const rule = await createRule(f, LOGS.ruleTitle);
    await saveSpec(f, 0);
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const search = searchStub();
    const result = await checkFeedbackConflict({ db, feedbackJudge, ...search }, job(f, BLOCKED));
    expect(result).toEqual({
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
      documentConflicts: [],
      scopeChange: NO_SCOPE,
    });
    expect(feedbackJudge.calls).toHaveLength(1);
    expect(feedbackJudge.calls[0]!.acceptanceCriteria).toEqual(CRITERIA);
    expect(await usageOf(f)).toEqual([
      expect.objectContaining({
        operation: "rule_conflict_check",
        issueId: f.issueId,
        model: "fake-feedback-conflict",
      }),
    ]);
    // A busca usa o feedback e os escopos do repositório (tenant, projeto e o próprio repositório).
    expect(search.calls).toHaveLength(1);
    expect(search.calls[0]).toMatchObject({
      tenantId: f.tenantId,
      issueId: f.issueId,
      query: BLOCKED,
      limit: FEEDBACK_CONFLICT_LIMITS.chunks,
    });
    expect(search.calls[0]!.scopes).toEqual([
      { scopeType: "tenant", scopeId: null },
      { scopeType: "project", scopeId: f.projectId },
      { scopeType: "repository", scopeId: f.repositoryId },
    ]);
  });

  it("trecho contrariado: cita o documento e a versão, uma vez por documento", async () => {
    const f = await createFixture();
    await saveSpec(f, 0);
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const search = searchStub([
      hit(),
      hit({ content: "Também é proibido enviar CPF por e-mail." }),
    ]);
    const result = await checkFeedbackConflict({ db, feedbackJudge, ...search }, job(f, SEND));
    expect(result).toEqual({
      status: "ok",
      conflicts: [],
      documentConflicts: [
        {
          documentId: "0190a000-0000-7000-8000-000000000001",
          documentVersionId: "0190a000-0000-7000-8000-000000000002",
          title: "politica-lgpd.pdf",
          version: 2,
          explanation: KNOWN.document.explanation,
        },
      ],
      scopeChange: NO_SCOPE,
    });
    expect(feedbackJudge.calls[0]!.chunks).toHaveLength(2);
    expect(feedbackJudge.calls[0]!.chunks[0]).toMatchObject({
      documentTitle: "politica-lgpd.pdf",
      documentVersion: 2,
    });
  });

  it("mudança de escopo: os critérios vêm da versão atual da spec", async () => {
    const f = await createFixture();
    await saveSpec(f, 0);
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const deps = { db, feedbackJudge, ...searchStub() };
    const result = await checkFeedbackConflict(deps, job(f, SCOPE));
    expect(result).toMatchObject({
      status: "ok",
      conflicts: [],
      scopeChange: {
        detected: true,
        affectedAcceptanceCriteria: ["AC-2"],
        explanation: KNOWN.scope.explanation,
      },
    });
    // A versão seguinte não tem mais o critério do e-mail: o mesmo feedback deixa de mudar o escopo.
    await saveSpec(f, 1, [CRITERIA[0]!]);
    expect(await checkFeedbackConflict(deps, job(f, SCOPE))).toMatchObject({
      scopeChange: NO_SCOPE,
    });
  });

  it("sem regra (ou só info), sem trecho e sem spec: nenhuma chamada à IA", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle, "info");
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const result = await checkFeedbackConflict(
      { db, feedbackJudge, ...searchStub() },
      job(f, BLOCKED),
    );
    expect(result).toEqual({
      status: "ok",
      conflicts: [],
      documentConflicts: [],
      scopeChange: NO_SCOPE,
    });
    expect(feedbackJudge.calls).toHaveLength(0);
    expect(await usageOf(f)).toEqual([]);
  });

  it("sem a busca injetada, julga só regras e critérios", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const result = await checkFeedbackConflict({ db, feedbackJudge }, job(f, BLOCKED));
    expect(result).toMatchObject({ status: "ok", conflicts: [{ ruleTitle: LOGS.ruleTitle }] });
    expect(feedbackJudge.calls[0]!.chunks).toEqual([]);
  });

  it("o feedback e os trechos chegam ao juiz sem segredos, e o trecho é cortado no limite", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const search = searchStub([
      hit({ content: "x".repeat(FEEDBACK_CONFLICT_LIMITS.chunkContent + 50) }),
    ]);
    await checkFeedbackConflict(
      { db, feedbackJudge, ...search },
      job(f, `usar o token ${secret}\r\nno deploy`),
    );
    const call = feedbackJudge.calls[0]!;
    expect(call.text).toBe(`usar o token ${SECRET_PLACEHOLDER}\nno deploy`);
    expect(search.calls[0]!.query).not.toContain(secret);
    expect(call.chunks[0]!.content).toHaveLength(FEEDBACK_CONFLICT_LIMITS.chunkContent);
  });

  it("o mesmo feedback com as mesmas regras, trechos e versão da spec reaproveita o veredito", async () => {
    const f = await createFixture();
    const rule = await createRule(f, LOGS.ruleTitle);
    await saveSpec(f, 0);
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const { cache, store } = memoryCache();
    const deps = { db, feedbackJudge, cache, ...searchStub([hit()]) };
    const first = await checkFeedbackConflict(deps, job(f, BLOCKED));
    const second = await checkFeedbackConflict(deps, job(f, BLOCKED));
    expect(second).toEqual(first);
    expect(feedbackJudge.calls).toHaveLength(1);
    // A chave não carrega o texto, e o valor não carrega o feedback.
    expect([...store.keys()].join()).not.toContain("CPF");
    expect([...store.values()].join()).not.toContain(BLOCKED);
    // Versão nova da spec (outros critérios) e versão nova da regra: julga de novo.
    await saveSpec(f, 1);
    await checkFeedbackConflict(deps, job(f, BLOCKED));
    expect(feedbackJudge.calls).toHaveLength(2);
    await db.withTenant(f.tenantId, (tx) =>
      rulesRepo.addRuleVersion(tx, rule.id, {
        versionId: uuidv7(),
        title: rule.title,
        description: "Outra descrição.",
        category: rule.category,
        severity: rule.severity,
        createdBy: f.userId,
      }),
    );
    await checkFeedbackConflict(deps, job(f, BLOCKED));
    expect(feedbackJudge.calls).toHaveLength(3);
  });

  it("mais de um lote de regras: trechos e critérios vão só no primeiro", async () => {
    const f = await createFixture();
    await saveSpec(f, 0);
    for (let i = 0; i < SPEC_CONFLICT_MAX_RULES; i += 1) await createRule(f, `Regra ${i}`);
    const last = await createRule(f, LOGS.ruleTitle);
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const result = await checkFeedbackConflict(
      { db, feedbackJudge, ...searchStub([hit()]) },
      job(f, BLOCKED),
    );
    expect(feedbackJudge.calls).toHaveLength(2);
    const [first, second] = feedbackJudge.calls;
    expect(first!.rules).toHaveLength(SPEC_CONFLICT_MAX_RULES);
    expect(first!.chunks).toHaveLength(1);
    expect(first!.acceptanceCriteria).toHaveLength(2);
    expect(second!.rules).toHaveLength(1);
    expect(second!.chunks).toEqual([]);
    expect(second!.acceptanceCriteria).toEqual([]);
    expect(first!.cacheText && second!.cacheText).toBe(true);
    expect(result).toMatchObject({ conflicts: [{ ruleVersionId: last.currentVersionId }] });
    expect(await usageOf(f)).toHaveLength(2);
  });

  it("resposta inutilizável do modelo: indisponível, com o consumo gravado e sem cache", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const feedbackJudge = new FakeFeedbackConflictJudge();
    feedbackJudge.failNext(
      (input) => new AiOutputError("refusal", "recusou", [feedbackJudge.usageOf(input)]),
    );
    const { cache, store } = memoryCache();
    const deps = { db, feedbackJudge, cache, ...searchStub() };
    expect(await checkFeedbackConflict(deps, job(f, BLOCKED))).toEqual({ status: "unavailable" });
    expect(await usageOf(f)).toHaveLength(1);
    expect(store.size).toBe(0);
    // Falha de rede sobe (o job falha e a API responde 503).
    feedbackJudge.failNext(new Error("ECONNRESET"));
    await expect(checkFeedbackConflict(deps, job(f, BLOCKED))).rejects.toThrow("ECONNRESET");
  });

  it("embeddings fora do ar: indisponível, sem chamar o juiz", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const search = searchStub(new EmbeddingsUnavailableError("fora do ar"));
    expect(await checkFeedbackConflict({ db, feedbackJudge, ...search }, job(f, BLOCKED))).toEqual({
      status: "unavailable",
    });
    expect(feedbackJudge.calls).toHaveLength(0);
  });

  it("tarefa ou repositório que não batem: indisponível", async () => {
    const f = await createFixture();
    const feedbackJudge = new FakeFeedbackConflictJudge();
    expect(
      await checkFeedbackConflict(
        { db, feedbackJudge },
        { ...job(f, BLOCKED), repositoryId: uuidv7() },
      ),
    ).toEqual({ status: "unavailable" });
  });
});
