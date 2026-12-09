// Feature 008: job `claude_md.consistency.check` da fila `rules` (CLAUDE.md × regra) e o encadeamento a partir
// da checagem regra × regra. Postgres real, fakes de GitHub e de IA.
import {
  FAKE_AI_CLAUDE_MD_CONFLICTS,
  FakeClaudeMdRuleJudge,
  FakeRuleConsistencyJudge,
} from "@issue-pilot/ai";
import {
  consistencyFindingsRepo,
  createDbClient,
  enterTenant,
  identityRepo,
  integrationsRepo,
  projectsRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type RuleView,
} from "@issue-pilot/db";
import {
  CLAUDE_MD_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_CHECK_JOB,
  RULES_QUEUE,
  type ClaudeMdRuleJobData,
} from "@issue-pilot/domain";
import {
  createIntegrationProviders,
  FAKE_GITHUB_REPOSITORIES,
  IntegrationError,
} from "@issue-pilot/integrations";
import type { Job } from "bullmq";
import { uuidv7 } from "uuidv7";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createQueues, type WorkerDeps } from "../src/queues.js";

const PUBLIC_RULE = FAKE_AI_CLAUDE_MD_CONFLICTS[0]!.ruleTitle;
const PUBLIC_API = FAKE_GITHUB_REPOSITORIES.find((r) => r.fullName === "acme/public-api")!;
const PAYMENTS = FAKE_GITHUB_REPOSITORIES.find((r) => r.fullName === "acme/payments")!;

let db: DbClient;
beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await db.close();
});
afterEach(() => vi.restoreAllMocks());

type Tenant = { tenantId: string; userId: string; projectId: string };

async function createTenant(): Promise<Tenant> {
  const tenantId = uuidv7();
  const userId = uuidv7();
  const projectId = uuidv7();
  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: tenantId,
      name: "Worker",
      slug: `worker-md-${tenantId.slice(-12)}`,
      workosOrganizationId: `org_${tenantId}`,
    });
    await enterTenant(tx, tenantId);
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `lead@${tenantId}.test`,
      name: "Tech Lead",
    });
    await projectsRepo.insertProject(tx, { id: projectId, tenantId, name: "Pagamentos" });
  });
  return { tenantId, userId, projectId };
}

/** Repositório vinculado com o `CLAUDE.md` validado no commit do fake. */
async function repository(t: Tenant, repo: (typeof FAKE_GITHUB_REPOSITORIES)[number], sha = "h1") {
  const id = uuidv7();
  await db.withTenant(t.tenantId, async (tx) => {
    await repositoriesRepo.insertRepository(tx, {
      id,
      tenantId: t.tenantId,
      projectId: t.projectId,
      provider: "github",
      externalId: repo.id,
      fullName: repo.fullName,
      defaultBranch: "main",
    });
    await repositoriesRepo.saveClaudeMdCheck(tx, id, {
      status: "valid",
      missingSections: [],
      commitSha: repo.head,
      contentSha256: sha,
      checkedAt: new Date(),
    });
  });
  return id;
}

function createRule(t: Tenant, title: string): Promise<RuleView> {
  return db.withTenant(t.tenantId, (tx) =>
    rulesRepo.insertRule(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: t.tenantId,
      scopeType: "tenant",
      scopeId: null,
      title,
      description: "Descrição.",
      category: "security",
      severity: "blocker",
      createdBy: t.userId,
    }),
  );
}

/** Fila `rules` com o fake de GitHub (instalação conectada do tenant, se pedida) e os juízes fake. */
async function rulesQueue(t: Tenant, options: { github?: boolean } = {}) {
  const providers = createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" });
  if (options.github !== false) {
    const installationId = uuidv7().slice(-10);
    await providers.fake!.gitAuth.verifyInstallationOwner("fake-ok", installationId);
    await db.withTenant(t.tenantId, (tx) =>
      integrationsRepo.upsertConnectedIntegration(tx, {
        id: uuidv7(),
        tenantId: t.tenantId,
        kind: "git",
        provider: "github",
        status: "connected",
        externalAccount: "acme",
        externalAccountId: installationId,
        grantedScopes: [],
        encryptedCredentials: null,
        connectedBy: t.userId,
      }),
    );
  }
  const judge = new FakeClaudeMdRuleJudge();
  const enqueued: ClaudeMdRuleJobData[] = [];
  const deps = {
    db,
    providers,
    ruleConsistency: new FakeRuleConsistencyJudge(),
    claudeMdConsistency: judge,
    enqueueRuleConsistency: async () => {},
    enqueueClaudeMdConsistency: async (job: ClaudeMdRuleJobData) => {
      enqueued.push(job);
    },
  } as unknown as WorkerDeps;
  const queue = createQueues(deps).find((q) => q.name === RULES_QUEUE)!;
  const run = (name: string, data: unknown = {}) => queue.processor({ name, data } as Job);
  return { run, judge, enqueued, providers };
}

function captureLogs() {
  const lines: string[] = [];
  const capture = (chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  vi.spyOn(process.stderr, "write").mockImplementation(capture);
  return lines;
}

const open = (t: Tenant, repositoryId: string) =>
  db.withTenant(t.tenantId, (tx) =>
    consistencyFindingsRepo.listOpenClaudeMdFindings(tx, [repositoryId]),
  );

describe("job claude_md.consistency.check: o arquivo mudou", () => {
  it("lê o CLAUDE.md do GitHub no commit validado, grava o achado e loga sem conteúdo", async () => {
    const t = await createTenant();
    const repo = await repository(t, PUBLIC_API);
    const rule = await createRule(t, PUBLIC_RULE);
    const { run, judge } = await rulesQueue(t);
    const logs = captureLogs();

    const result = await run(CLAUDE_MD_CONSISTENCY_CHECK_JOB, {
      tenantId: t.tenantId,
      repositoryId: repo,
    });
    expect(result).toEqual({ status: "checked", findings: 1, calls: 1, copied: false });
    expect(judge.calls[0]!.claudeMd).toBe(PUBLIC_API.claudeMd);
    expect(await open(t, repo)).toEqual([
      expect.objectContaining({
        ruleVersionId: rule.currentVersionId,
        claudeMdCommitSha: PUBLIC_API.head,
      }),
    ]);
    const logged = logs.join("\n");
    expect(logged).toContain(repo);
    expect(logged).not.toContain("rotas de /public");
    expect(logged).not.toContain(PUBLIC_RULE);
  });

  it("GitHub não conectado: pula sem chamar o modelo", async () => {
    const t = await createTenant();
    const repo = await repository(t, PUBLIC_API);
    await createRule(t, PUBLIC_RULE);
    const { run, judge } = await rulesQueue(t, { github: false });
    captureLogs();
    expect(
      await run(CLAUDE_MD_CONSISTENCY_CHECK_JOB, { tenantId: t.tenantId, repositoryId: repo }),
    ).toEqual({ status: "skipped", reason: "no_file" });
    expect(judge.calls).toHaveLength(0);
  });

  it("GitHub fora do ar: o erro sobe para o BullMQ tentar de novo, sem a mensagem no log", async () => {
    const t = await createTenant();
    const repo = await repository(t, PUBLIC_API);
    await createRule(t, PUBLIC_RULE);
    const { run, providers } = await rulesQueue(t);
    const original = providers.git.create;
    vi.spyOn(providers.git, "create").mockImplementation((connection) => ({
      ...original(connection),
      getFile: async () => {
        throw new IntegrationError("unavailable", "falha simulada com token ghs_secreto");
      },
    }));
    const logs = captureLogs();
    await expect(
      run(CLAUDE_MD_CONSISTENCY_CHECK_JOB, { tenantId: t.tenantId, repositoryId: repo }),
    ).rejects.toBeInstanceOf(IntegrationError);
    expect(logs.join("\n")).not.toContain("ghs_secreto");
    expect(await open(t, repo)).toEqual([]);
  });

  it("conteúdo que muda durante o julgamento: o job falha para ser repetido com o conteúdo novo", async () => {
    const t = await createTenant();
    const repo = await repository(t, PUBLIC_API);
    await createRule(t, PUBLIC_RULE);
    const { run, judge } = await rulesQueue(t);
    const judgeOnce = judge.judge.bind(judge);
    vi.spyOn(judge, "judge").mockImplementation(async (input) => {
      await db.withTenant(t.tenantId, (tx) =>
        repositoriesRepo.saveClaudeMdCheck(tx, repo, {
          status: "valid",
          missingSections: [],
          commitSha: PUBLIC_API.head,
          contentSha256: "h2",
          checkedAt: new Date(),
        }),
      );
      return judgeOnce(input);
    });
    captureLogs();
    await expect(
      run(CLAUDE_MD_CONSISTENCY_CHECK_JOB, { tenantId: t.tenantId, repositoryId: repo }),
    ).rejects.toThrow(/mudou durante a checagem/);
    expect(await open(t, repo)).toEqual([]);
  });

  it("dados do job inválidos são recusados", async () => {
    const t = await createTenant();
    const { run } = await rulesQueue(t, { github: false });
    captureLogs();
    for (const data of [
      {},
      { tenantId: t.tenantId },
      { tenantId: "x", repositoryId: uuidv7() },
      { tenantId: t.tenantId, repositoryId: "x" },
      { tenantId: t.tenantId, ruleId: uuidv7() },
      { tenantId: t.tenantId, ruleId: uuidv7(), version: "1" },
    ]) {
      await expect(run(CLAUDE_MD_CONSISTENCY_CHECK_JOB, data)).rejects.toThrow(/dados inválidos/);
    }
  });
});

describe("job claude_md.consistency.check: a regra mudou", () => {
  it("compara a regra com os repositórios em que ela vale", async () => {
    const t = await createTenant();
    const conflicting = await repository(t, PUBLIC_API, "h1");
    const clean = await repository(t, PAYMENTS, "h2");
    const rule = await createRule(t, PUBLIC_RULE);
    const { run } = await rulesQueue(t);
    captureLogs();
    const result = await run(CLAUDE_MD_CONSISTENCY_CHECK_JOB, {
      tenantId: t.tenantId,
      ruleId: rule.id,
      version: 1,
    });
    expect(result).toEqual({ status: "checked", repositories: 2, calls: 2, findings: 1 });
    expect(await open(t, conflicting)).toHaveLength(1);
    expect(await open(t, clean)).toEqual([]);
  });
});

describe("encadeamento a partir de rules.consistency.check", () => {
  it("versão conferida enfileira a checagem do CLAUDE.md para a regra; a já conferida, não", async () => {
    const t = await createTenant();
    const rule = await createRule(t, PUBLIC_RULE);
    const { run, enqueued } = await rulesQueue(t, { github: false });
    captureLogs();
    const job = { tenantId: t.tenantId, ruleId: rule.id, version: 1 };
    expect(await run(RULE_CONSISTENCY_CHECK_JOB, job)).toMatchObject({ status: "checked" });
    expect(enqueued).toEqual([{ tenantId: t.tenantId, ruleId: rule.id, version: 1 }]);
    expect(await run(RULE_CONSISTENCY_CHECK_JOB, job)).toEqual({
      status: "skipped",
      reason: "already_checked",
    });
    expect(enqueued).toHaveLength(1);
  });

  it("falha ao enfileirar não derruba a checagem regra × regra já gravada", async () => {
    const t = await createTenant();
    const rule = await createRule(t, PUBLIC_RULE);
    const logs = captureLogs();
    const broken = createQueues({
      db,
      ruleConsistency: new FakeRuleConsistencyJudge(),
      claudeMdConsistency: new FakeClaudeMdRuleJudge(),
      enqueueRuleConsistency: async () => {},
      enqueueClaudeMdConsistency: async () => {
        throw new Error("connect ECONNREFUSED redis://usuario:senha-secreta@redis:6379");
      },
    } as unknown as WorkerDeps).find((q) => q.name === RULES_QUEUE)!;
    const result = await broken.processor({
      name: RULE_CONSISTENCY_CHECK_JOB,
      data: { tenantId: t.tenantId, ruleId: rule.id, version: 1 },
    } as Job);
    expect(result).toMatchObject({ status: "checked" });
    expect(logs.join("\n")).toContain("falha ao enfileirar a checagem do CLAUDE.md");
    expect(logs.join("\n")).not.toContain("senha-secreta");
  });
});
