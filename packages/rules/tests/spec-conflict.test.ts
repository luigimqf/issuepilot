// Validação de conflito texto × regras (feature 011; ADR-0014) contra Postgres real, com o juiz fake.
import {
  AiOutputError,
  FAKE_AI_SPEC_CONFLICTS,
  FakeSpecConflictJudge,
  SPEC_CONFLICT_MAX_RULES,
} from "@issue-pilot/ai";
import {
  aiUsageRepo,
  createDbClient,
  enterTenant,
  identityRepo,
  issuesRepo,
  projectsRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type RuleView,
} from "@issue-pilot/db";
import { SECRET_PLACEHOLDER } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkRuleConflict, type RuleConflictCache } from "../src/index.js";

let db: DbClient;
beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await db.close();
});

const LOGS = FAKE_AI_SPEC_CONFLICTS[0]!;
const CONFLICTING = `# Spec\n\n## Design técnico\nPara depurar, ${LOGS.phrase} do cliente nos logs.\n`;
const CLEAN = "# Spec\n\n## Design técnico\nNova rota na API de pagamentos.\n";

interface Fixture {
  tenantId: string;
  userId: string;
  projectId: string;
  repositoryId: string;
  issueId: string;
}

let seq = 0;

async function createFixture(): Promise<Fixture> {
  const tenantId = uuidv7();
  const userId = uuidv7();
  const projectId = uuidv7();
  const repositoryId = uuidv7();
  const issueId = uuidv7();
  seq += 1;
  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: tenantId,
      name: "Conflito",
      slug: `conflito-${tenantId.slice(-12)}`,
      workosOrganizationId: `org_${tenantId}`,
    });
    await enterTenant(tx, tenantId);
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `dev@${tenantId}.test`,
      name: "Dev",
    });
    await projectsRepo.insertProject(tx, { id: projectId, tenantId, name: "Pagamentos" });
    await repositoriesRepo.insertRepository(tx, {
      id: repositoryId,
      tenantId,
      projectId,
      provider: "github",
      externalId: uuidv7(),
      fullName: "acme/payments",
      defaultBranch: "main",
    });
    await issuesRepo.insertIssue(tx, {
      id: issueId,
      tenantId,
      projectId,
      externalProvider: "jira",
      externalId: issueId,
      externalKey: `PAG-${seq}`,
      externalUrl: `https://acme.atlassian.net/browse/PAG-${seq}`,
      title: "Pagar com Pix",
      issueType: "feature",
      state: "spec_generating",
    });
  });
  return { tenantId, userId, projectId, repositoryId, issueId };
}

function createRule(
  f: Fixture,
  title: string,
  options: {
    severity?: "blocker" | "warning" | "info";
    scope?: { scopeType: "tenant" | "project" | "repository"; scopeId: string | null };
    description?: string;
  } = {},
): Promise<RuleView> {
  return db.withTenant(f.tenantId, (tx) =>
    rulesRepo.insertRule(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: f.tenantId,
      ...(options.scope ?? { scopeType: "tenant", scopeId: null }),
      title,
      description: options.description ?? "Descrição.",
      category: "compliance",
      severity: options.severity ?? "blocker",
      createdBy: f.userId,
    }),
  );
}

/** Cache na memória, com o mesmo contrato do Redis do worker. */
function memoryCache() {
  const store = new Map<string, string>();
  const ttls: number[] = [];
  const cache: RuleConflictCache = {
    get: async (key) => store.get(key) ?? null,
    set: async (key, value, ttlSeconds) => {
      store.set(key, value);
      ttls.push(ttlSeconds);
    },
  };
  return { cache, store, ttls };
}

const job = (f: Fixture, text: string, overrides: Record<string, unknown> = {}) => ({
  tenantId: f.tenantId,
  issueId: f.issueId,
  repositoryId: f.repositoryId,
  subject: "spec" as const,
  text,
  ...overrides,
});

const usageOf = (f: Fixture) => db.withTenant(f.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));

describe("checkRuleConflict", () => {
  it("aponta a regra ferida com título, versão e severidade, e grava o consumo com a tarefa", async () => {
    const f = await createFixture();
    const rule = await createRule(f, LOGS.ruleTitle);
    await createRule(f, "Migrações precisam ser reversíveis", { severity: "warning" });
    const judge = new FakeSpecConflictJudge();
    const result = await checkRuleConflict({ db, judge }, job(f, CONFLICTING));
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
    });
    expect(judge.calls).toHaveLength(1);
    expect(judge.calls[0]!.subject).toBe("spec");
    expect(await usageOf(f)).toEqual([
      expect.objectContaining({
        operation: "rule_conflict_check",
        issueId: f.issueId,
        provider: "fake",
        model: "fake-spec-conflict",
      }),
    ]);
  });

  it("texto sem conflito: lista vazia", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const result = await checkRuleConflict(
      { db, judge: new FakeSpecConflictJudge() },
      job(f, CLEAN),
    );
    expect(result).toEqual({ status: "ok", conflicts: [] });
  });

  it("sem regra efetiva (ou só regras info) não chama a IA nem grava consumo", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle, { severity: "info" });
    const judge = new FakeSpecConflictJudge();
    expect(await checkRuleConflict({ db, judge }, job(f, CONFLICTING))).toEqual({
      status: "ok",
      conflicts: [],
    });
    expect(judge.calls).toHaveLength(0);
    expect(await usageOf(f)).toEqual([]);
  });

  it("valem as regras do tenant, do projeto e do repositório informado; as de outro repositório, não", async () => {
    const f = await createFixture();
    const otherRepository = uuidv7();
    const otherProject = uuidv7();
    await db.withTenant(f.tenantId, async (tx) => {
      await projectsRepo.insertProject(tx, {
        id: otherProject,
        tenantId: f.tenantId,
        name: "Outro",
      });
      await repositoriesRepo.insertRepository(tx, {
        id: otherRepository,
        tenantId: f.tenantId,
        projectId: f.projectId,
        provider: "github",
        externalId: uuidv7(),
        fullName: "acme/checkout",
        defaultBranch: "main",
      });
    });
    await createRule(f, LOGS.ruleTitle, {
      scope: { scopeType: "repository", scopeId: otherRepository },
    });
    await createRule(f, `${LOGS.ruleTitle} (outro projeto)`, {
      scope: { scopeType: "project", scopeId: otherProject },
    });
    const judge = new FakeSpecConflictJudge();
    // Só há regras de outro repositório e de outro projeto: nada a julgar.
    expect(await checkRuleConflict({ db, judge }, job(f, CONFLICTING))).toEqual({
      status: "ok",
      conflicts: [],
    });
    expect(judge.calls).toHaveLength(0);
    const own = await createRule(f, LOGS.ruleTitle, {
      scope: { scopeType: "repository", scopeId: f.repositoryId },
    });
    const project = await createRule(f, `${LOGS.ruleTitle} (projeto)`, {
      scope: { scopeType: "project", scopeId: f.projectId },
    });
    const result = await checkRuleConflict({ db, judge }, job(f, CONFLICTING));
    if (result.status !== "ok") throw new Error(result.status);
    expect(result.conflicts.map((c) => c.ruleVersionId).sort()).toEqual(
      [own.currentVersionId, project.currentVersionId].sort(),
    );
    expect(judge.calls[0]!.rules).toHaveLength(2);
  });

  it("cache: o mesmo texto com as mesmas versões de regra faz uma chamada só (pré-checagem + save_spec)", async () => {
    const f = await createFixture();
    const rule = await createRule(f, LOGS.ruleTitle);
    const judge = new FakeSpecConflictJudge();
    const { cache, ttls } = memoryCache();
    const deps = { db, judge, cache, cacheTtlSeconds: 1800 };
    const first = await checkRuleConflict(deps, job(f, CONFLICTING));
    // CRLF no lugar de LF não é outro texto.
    const second = await checkRuleConflict(deps, job(f, CONFLICTING.replaceAll("\n", "\r\n")));
    expect(second).toEqual(first);
    expect(judge.calls).toHaveLength(1);
    expect(await usageOf(f)).toHaveLength(1);
    expect(ttls).toEqual([1800]);
    // Texto diferente, ou versão nova de uma regra: julga de novo.
    await checkRuleConflict(deps, job(f, `${CONFLICTING}\nMais uma linha.`));
    expect(judge.calls).toHaveLength(2);
    await db.withTenant(f.tenantId, (tx) =>
      rulesRepo.addRuleVersion(tx, rule.id, {
        versionId: uuidv7(),
        title: rule.title,
        description: "Descrição nova.",
        category: rule.category,
        severity: rule.severity,
        createdBy: f.userId,
      }),
    );
    const third = await checkRuleConflict(deps, job(f, CONFLICTING));
    expect(judge.calls).toHaveLength(3);
    expect(third).toMatchObject({ status: "ok", conflicts: [{ ruleVersion: 2 }] });
  });

  it("o cache não vaza entre tenants nem entre assuntos", async () => {
    const [a, b] = [await createFixture(), await createFixture()];
    await createRule(a, LOGS.ruleTitle);
    await createRule(b, LOGS.ruleTitle);
    const judge = new FakeSpecConflictJudge();
    const { cache } = memoryCache();
    await checkRuleConflict({ db, judge, cache }, job(a, CONFLICTING));
    await checkRuleConflict({ db, judge, cache }, job(b, CONFLICTING));
    await checkRuleConflict({ db, judge, cache }, job(a, CONFLICTING, { subject: "feedback" }));
    expect(judge.calls).toHaveLength(3);
  });

  it("cache fora do ar não impede o julgamento", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const broken: RuleConflictCache = {
      get: async () => {
        throw new Error("redis fora");
      },
      set: async () => {
        throw new Error("redis fora");
      },
    };
    const result = await checkRuleConflict(
      { db, judge: new FakeSpecConflictJudge(), cache: broken },
      job(f, CONFLICTING),
    );
    expect(result).toMatchObject({ status: "ok", conflicts: [{ ruleTitle: LOGS.ruleTitle }] });
  });

  it("o texto chega ao juiz já sem segredos, e o segredo não entra na chave do cache", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const judge = new FakeSpecConflictJudge();
    const { cache, store } = memoryCache();
    const secret = "ghp_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ";
    await checkRuleConflict({ db, judge, cache }, job(f, `${CLEAN}\nToken: ${secret}`));
    expect(judge.calls[0]!.text).not.toContain(secret);
    expect(judge.calls[0]!.text).toContain(SECRET_PLACEHOLDER);
    expect([...store.keys(), ...store.values()].join(" ")).not.toContain(secret);
  });

  it("resposta inutilizável do modelo: `unavailable`, com o consumo gravado e sem veredito no cache", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const judge = new FakeSpecConflictJudge();
    const { cache, store } = memoryCache();
    judge.failNext(
      (input) => new AiOutputError("refusal", "recusa simulada", [judge.usageOf(input)]),
    );
    expect(await checkRuleConflict({ db, judge, cache }, job(f, CONFLICTING))).toEqual({
      status: "unavailable",
    });
    expect(await usageOf(f)).toHaveLength(1);
    expect(store.size).toBe(0);
    // A tentativa seguinte julga normalmente.
    expect(await checkRuleConflict({ db, judge, cache }, job(f, CONFLICTING))).toMatchObject({
      status: "ok",
    });
  });

  it("falha de rede do fornecedor sobe (o job falha e a API responde 503)", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const judge = new FakeSpecConflictJudge();
    judge.failNext(new Error("ECONNRESET"));
    await expect(checkRuleConflict({ db, judge }, job(f, CONFLICTING))).rejects.toThrow(
      "ECONNRESET",
    );
  });

  it("mais regras que um lote: uma chamada por lote, com o texto marcado para o cache de prompt", async () => {
    const f = await createFixture();
    for (let index = 0; index < SPEC_CONFLICT_MAX_RULES + 1; index += 1) {
      await createRule(f, `Regra ${String(index).padStart(2, "0")}`);
    }
    const judge = new FakeSpecConflictJudge();
    await checkRuleConflict({ db, judge }, job(f, CLEAN));
    expect(judge.calls.map((call) => [call.rules.length, call.cacheText])).toEqual([
      [SPEC_CONFLICT_MAX_RULES, true],
      [1, true],
    ]);
    expect(await usageOf(f)).toHaveLength(2);
  });

  it("lote que falha depois de outro que deu certo: `unavailable`, com o consumo dos dois gravado e sem cache", async () => {
    const f = await createFixture();
    for (let index = 0; index < SPEC_CONFLICT_MAX_RULES + 1; index += 1) {
      await createRule(f, `Regra ${String(index).padStart(2, "0")}`);
    }
    const judge = new FakeSpecConflictJudge();
    const { cache, store } = memoryCache();
    judge.failNext(
      (input) => new AiOutputError("refusal", "recusa simulada", [judge.usageOf(input)]),
      { successesBefore: 1 },
    );
    expect(await checkRuleConflict({ db, judge, cache }, job(f, CLEAN))).toEqual({
      status: "unavailable",
    });
    // O primeiro lote respondeu e o segundo foi recusado: as duas chamadas foram cobradas.
    expect(await usageOf(f)).toHaveLength(2);
    expect(store.size).toBe(0);
  });

  it("tarefa ou repositório que não existem: `unavailable`, sem chamada", async () => {
    const f = await createFixture();
    await createRule(f, LOGS.ruleTitle);
    const judge = new FakeSpecConflictJudge();
    for (const overrides of [{ issueId: uuidv7() }, { repositoryId: uuidv7() }]) {
      expect(await checkRuleConflict({ db, judge }, job(f, CONFLICTING, overrides))).toEqual({
        status: "unavailable",
      });
    }
    expect(judge.calls).toHaveLength(0);
  });
});
