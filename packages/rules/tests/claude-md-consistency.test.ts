// Checagem `CLAUDE.md` × regra (feature 008) contra Postgres real, com o juiz fake.
import {
  AiOutputError,
  CLAUDE_MD_CONSISTENCY_MAX_CHARS,
  FAKE_AI_CLAUDE_MD_CONFLICTS,
  FakeClaudeMdRuleJudge,
} from "@issue-pilot/ai";
import {
  aiUsageRepo,
  consistencyFindingsRepo,
  createDbClient,
  enterTenant,
  identityRepo,
  projectsRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type RuleView,
} from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkRepositoryClaudeMd,
  checkRuleAgainstClaudeMd,
  CLAUDE_MD_CONSISTENCY_BATCH_SIZE,
} from "../src/index.js";

let db: DbClient;
beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await db.close();
});

const PUBLIC_RULE = FAKE_AI_CLAUDE_MD_CONFLICTS[0]!.ruleTitle;
const CONFLICTING = `# CLAUDE.md\n\nAs ${FAKE_AI_CLAUDE_MD_CONFLICTS[0]!.excerpt}.\n`;
const CLEAN = "# CLAUDE.md\n\n## Arquitetura e pastas\nTudo em apps/.\n";

type Tenant = { tenantId: string; userId: string };

async function createTenant(): Promise<Tenant> {
  const tenantId = uuidv7();
  const userId = uuidv7();
  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: tenantId,
      name: "Regras",
      slug: `claude-md-${tenantId.slice(-12)}`,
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
  });
  return { tenantId, userId };
}

async function project(t: Tenant, name: string): Promise<string> {
  const id = uuidv7();
  await db.withTenant(t.tenantId, (tx) =>
    projectsRepo.insertProject(tx, { id, tenantId: t.tenantId, name }),
  );
  return id;
}

/** Repositório com o `CLAUDE.md` validado (`contentSha` = nome do conteúdo nos testes); `null` = sem arquivo. */
async function repository(
  t: Tenant,
  projectId: string,
  fullName: string,
  contentSha: string | null,
): Promise<string> {
  const id = uuidv7();
  await db.withTenant(t.tenantId, async (tx) => {
    await repositoriesRepo.insertRepository(tx, {
      id,
      tenantId: t.tenantId,
      projectId,
      provider: "github",
      externalId: uuidv7(),
      fullName,
      defaultBranch: "main",
    });
    await repositoriesRepo.saveClaudeMdCheck(tx, id, {
      status: contentSha === null ? "missing" : "valid",
      missingSections: [],
      commitSha: `commit-${fullName}`,
      contentSha256: contentSha,
      checkedAt: new Date(),
    });
  });
  return id;
}

function createRule(
  t: Tenant,
  title: string,
  scope: { scopeType: "tenant" | "project" | "repository"; scopeId: string | null } = {
    scopeType: "tenant",
    scopeId: null,
  },
): Promise<RuleView> {
  return db.withTenant(t.tenantId, (tx) =>
    rulesRepo.insertRule(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: t.tenantId,
      ...scope,
      title,
      description: "Descrição.",
      category: "security",
      severity: "blocker",
      createdBy: t.userId,
    }),
  );
}

/** Conteúdo por repositório (pelo nome); o leitor conta as leituras. */
function setup(files: Record<string, string | null>) {
  const judge = new FakeClaudeMdRuleJudge();
  const reads: string[] = [];
  const deps = {
    db,
    judge,
    readClaudeMd: async (repo: { fullName: string; commitSha: string }) => {
      reads.push(repo.fullName);
      expect(repo.commitSha).toBe(`commit-${repo.fullName}`);
      return files[repo.fullName] ?? null;
    },
  };
  return { deps, judge, reads };
}

const open = (t: Tenant, repositoryIds: string[]) =>
  db.withTenant(t.tenantId, (tx) =>
    consistencyFindingsRepo.listOpenClaudeMdFindings(tx, repositoryIds),
  );
const repoRow = (t: Tenant, id: string) =>
  db.withTenant(t.tenantId, (tx) => repositoriesRepo.findRepository(tx, id));
const usage = (t: Tenant) => db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));

describe("checkRepositoryClaudeMd (o arquivo mudou)", () => {
  it("grava um achado por regra em conflito, o consumo e marca o conteúdo como comparado", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repo = await repository(t, pag, "acme/public-api", "h1");
    const rule = await createRule(t, PUBLIC_RULE);
    await createRule(t, "Migrações precisam ser reversíveis", {
      scopeType: "project",
      scopeId: pag,
    });
    const { deps, judge } = setup({ "acme/public-api": CONFLICTING });

    const result = await checkRepositoryClaudeMd(deps, {
      tenantId: t.tenantId,
      repositoryId: repo,
    });
    expect(result).toEqual({ status: "checked", findings: 1, calls: 1, copied: false });
    expect(judge.calls[0]!.rules.map((r) => r.title).sort()).toEqual(
      ["Migrações precisam ser reversíveis", PUBLIC_RULE].sort(),
    );
    expect(judge.calls[0]!.cacheClaudeMd).toBe(false);
    expect(await open(t, [repo])).toEqual([
      expect.objectContaining({
        repositoryId: repo,
        ruleVersionId: rule.currentVersionId,
        claudeMdCommitSha: "commit-acme/public-api",
        explanation: FAKE_AI_CLAUDE_MD_CONFLICTS[0]!.explanation,
      }),
    ]);
    expect((await repoRow(t, repo))?.claudeMdConsistencySha256).toBe("h1");
    expect(await usage(t)).toEqual([
      expect.objectContaining({ operation: "consistency_check", provider: "fake" }),
    ]);

    // Já comparado: a repetição não lê o arquivo nem chama o modelo.
    const again = await checkRepositoryClaudeMd(deps, { tenantId: t.tenantId, repositoryId: repo });
    expect(again).toEqual({ status: "skipped", reason: "already_checked" });
    expect(judge.calls).toHaveLength(1);
  });

  it("conteúdo novo troca os achados antigos pelos do conteúdo novo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repo = await repository(t, pag, "acme/api", "h1");
    await createRule(t, PUBLIC_RULE);
    const files: Record<string, string> = { "acme/api": CONFLICTING };
    const { deps } = setup(files);
    await checkRepositoryClaudeMd(deps, { tenantId: t.tenantId, repositoryId: repo });
    expect(await open(t, [repo])).toHaveLength(1);

    files["acme/api"] = CLEAN;
    await db.withTenant(t.tenantId, (tx) =>
      repositoriesRepo.saveClaudeMdCheck(tx, repo, {
        status: "valid",
        missingSections: [],
        commitSha: "commit-acme/api",
        contentSha256: "h2",
        checkedAt: new Date(),
      }),
    );
    const result = await checkRepositoryClaudeMd(deps, {
      tenantId: t.tenantId,
      repositoryId: repo,
    });
    expect(result).toMatchObject({ status: "checked", findings: 0 });
    expect(await open(t, [repo])).toEqual([]);
  });

  it("nada a comparar: sem arquivo, sem regras ou repositório desvinculado não chamam o modelo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const noFile = await repository(t, pag, "acme/legacy", null);
    const noRules = await repository(t, pag, "acme/api", "h1");
    const { deps, judge, reads } = setup({ "acme/api": CONFLICTING });
    const run = (repositoryId: string) =>
      checkRepositoryClaudeMd(deps, { tenantId: t.tenantId, repositoryId });

    expect(await run(noFile)).toEqual({ status: "skipped", reason: "no_file" });
    expect(await run(uuidv7())).toEqual({ status: "skipped", reason: "not_found" });
    // Sem regra ativa efetiva: conta como comparado, sem ler o arquivo.
    expect(await run(noRules)).toEqual({ status: "checked", findings: 0, calls: 0, copied: false });
    expect((await repoRow(t, noRules))?.claudeMdConsistencySha256).toBe("h1");
    expect(judge.calls).toHaveLength(0);
    expect(reads).toEqual([]);
    expect(await usage(t)).toEqual([]);
  });

  it("arquivo acima do limite ou que sumiu no GitHub é pulado, sem cortar o conteúdo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const big = await repository(t, pag, "acme/big", "h1");
    const gone = await repository(t, pag, "acme/gone", "h2");
    await createRule(t, PUBLIC_RULE);
    const { deps, judge } = setup({
      "acme/big": "x".repeat(CLAUDE_MD_CONSISTENCY_MAX_CHARS + 1),
      "acme/gone": null,
    });
    expect(
      await checkRepositoryClaudeMd(deps, { tenantId: t.tenantId, repositoryId: big }),
    ).toEqual({ status: "skipped", reason: "too_large" });
    expect(
      await checkRepositoryClaudeMd(deps, { tenantId: t.tenantId, repositoryId: gone }),
    ).toEqual({ status: "skipped", reason: "no_file" });
    expect(judge.calls).toHaveLength(0);
  });

  it("mais de um lote de regras: uma chamada por lote, com o arquivo marcado para o cache", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repo = await repository(t, pag, "acme/api", "h1");
    for (let i = 0; i < CLAUDE_MD_CONSISTENCY_BATCH_SIZE; i += 1) await createRule(t, `Regra ${i}`);
    const rule = await createRule(t, PUBLIC_RULE);
    const { deps, judge } = setup({ "acme/api": CONFLICTING });
    const result = await checkRepositoryClaudeMd(deps, {
      tenantId: t.tenantId,
      repositoryId: repo,
    });
    expect(result).toEqual({ status: "checked", findings: 1, calls: 2, copied: false });
    expect(judge.calls.map((call) => call.rules.length).sort()).toEqual([
      1,
      CLAUDE_MD_CONSISTENCY_BATCH_SIZE,
    ]);
    expect(judge.calls.every((call) => call.cacheClaudeMd === true)).toBe(true);
    expect((await open(t, [repo])).map((f) => f.ruleVersionId)).toEqual([rule.currentVersionId]);
    expect(await usage(t)).toHaveLength(2);
  });

  it("copia os achados de outro repositório com o mesmo conteúdo e as mesmas regras, sem chamar o modelo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const first = await repository(t, pag, "acme/a", "h1");
    const second = await repository(t, pag, "acme/b", "h1");
    const rule = await createRule(t, PUBLIC_RULE);
    const { deps, judge, reads } = setup({ "acme/a": CONFLICTING, "acme/b": CONFLICTING });
    await checkRepositoryClaudeMd(deps, { tenantId: t.tenantId, repositoryId: first });

    const result = await checkRepositoryClaudeMd(deps, {
      tenantId: t.tenantId,
      repositoryId: second,
    });
    expect(result).toEqual({ status: "checked", findings: 1, calls: 0, copied: true });
    expect(judge.calls).toHaveLength(1);
    expect(reads).toEqual(["acme/a"]);
    expect(await open(t, [second])).toEqual([
      expect.objectContaining({
        ruleVersionId: rule.currentVersionId,
        claudeMdCommitSha: "commit-acme/b",
      }),
    ]);
    expect((await repoRow(t, second))?.claudeMdConsistencySha256).toBe("h1");
  });

  it("não copia quando as regras efetivas são outras (regra só de um repositório)", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const first = await repository(t, pag, "acme/a", "h1");
    const second = await repository(t, pag, "acme/b", "h1");
    await createRule(t, "Regra comum");
    await createRule(t, PUBLIC_RULE, { scopeType: "repository", scopeId: second });
    const { deps, judge } = setup({ "acme/a": CONFLICTING, "acme/b": CONFLICTING });
    await checkRepositoryClaudeMd(deps, { tenantId: t.tenantId, repositoryId: first });
    expect(await open(t, [first])).toEqual([]);

    const result = await checkRepositoryClaudeMd(deps, {
      tenantId: t.tenantId,
      repositoryId: second,
    });
    expect(result).toEqual({ status: "checked", findings: 1, calls: 1, copied: false });
    expect(judge.calls).toHaveLength(2);
  });

  it("o arquivo mudou durante o julgamento: o veredito é descartado e nada é gravado", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repo = await repository(t, pag, "acme/api", "h1");
    await createRule(t, PUBLIC_RULE);
    const { deps } = setup({ "acme/api": CONFLICTING });
    const original = deps.readClaudeMd;
    deps.readClaudeMd = async (target) => {
      // Enquanto o worker lê e julga, chega um push com outro conteúdo.
      await db.withTenant(t.tenantId, (tx) =>
        repositoriesRepo.saveClaudeMdCheck(tx, repo, {
          status: "valid",
          missingSections: [],
          commitSha: "commit-novo",
          contentSha256: "h2",
          checkedAt: new Date(),
        }),
      );
      return original(target);
    };
    const result = await checkRepositoryClaudeMd(deps, {
      tenantId: t.tenantId,
      repositoryId: repo,
    });
    expect(result).toEqual({ status: "skipped", reason: "stale" });
    expect(await open(t, [repo])).toEqual([]);
    expect((await repoRow(t, repo))?.claudeMdConsistencySha256).toBeNull();
    // A chamada foi feita e cobrada: o consumo fica gravado.
    expect(await usage(t)).toHaveLength(1);
  });

  it("resposta descartada: o consumo é gravado e o erro sobe para o job tentar de novo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repo = await repository(t, pag, "acme/api", "h1");
    await createRule(t, PUBLIC_RULE);
    const { deps, judge } = setup({ "acme/api": CONFLICTING });
    judge.failNext(
      (input) => new AiOutputError("refusal", "recusa simulada", [judge.usageOf(input)]),
    );
    await expect(
      checkRepositoryClaudeMd(deps, { tenantId: t.tenantId, repositoryId: repo }),
    ).rejects.toMatchObject({ reason: "refusal" });
    expect(await usage(t)).toHaveLength(1);
    expect(await open(t, [repo])).toEqual([]);
    expect((await repoRow(t, repo))?.claudeMdConsistencySha256).toBeNull();
  });
});

describe("checkRuleAgainstClaudeMd (a regra mudou)", () => {
  it("uma chamada por conteúdo distinto; o veredito vale para todos os repositórios do grupo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const a = await repository(t, pag, "acme/a", "h1");
    const b = await repository(t, pag, "acme/b", "h1");
    const c = await repository(t, pag, "acme/c", "h2");
    await repository(t, pag, "acme/sem-arquivo", null);
    const rule = await createRule(t, PUBLIC_RULE);
    const { deps, judge, reads } = setup({
      "acme/a": CONFLICTING,
      "acme/b": CONFLICTING,
      "acme/c": CLEAN,
    });

    const result = await checkRuleAgainstClaudeMd(deps, { tenantId: t.tenantId, ruleId: rule.id });
    expect(result).toEqual({ status: "checked", repositories: 3, calls: 2, findings: 2 });
    expect(judge.calls).toHaveLength(2);
    expect(judge.calls.every((call) => call.rules.length === 1)).toBe(true);
    expect(reads.sort()).toEqual(["acme/a", "acme/c"]);
    expect((await open(t, [a, b, c])).map((f) => f.repositoryId).sort()).toEqual([a, b].sort());
    // O job da regra não marca o conteúdo como comparado com todas as regras.
    expect((await repoRow(t, a))?.claudeMdConsistencySha256).toBeNull();
    expect(await usage(t)).toHaveLength(2);
  });

  it("só mexe nos achados daquela regra; os de outras regras ficam", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const repo = await repository(t, pag, "acme/a", "h1");
    const other = await createRule(t, "Outra regra");
    await db.withTenant(t.tenantId, (tx) =>
      consistencyFindingsRepo.insertFinding(tx, {
        id: uuidv7(),
        tenantId: t.tenantId,
        kind: "claude_md_rule",
        repositoryId: repo,
        claudeMdCommitSha: "commit-acme/a",
        ruleVersionIds: [other.currentVersionId],
        explanation: "Achado de outra regra.",
      }),
    );
    const rule = await createRule(t, PUBLIC_RULE);
    const { deps } = setup({ "acme/a": CONFLICTING });
    await checkRuleAgainstClaudeMd(deps, { tenantId: t.tenantId, ruleId: rule.id });
    expect((await open(t, [repo])).map((f) => f.ruleVersionId).sort()).toEqual(
      [other.currentVersionId, rule.currentVersionId].sort(),
    );
    // Rodar de novo não duplica.
    await checkRuleAgainstClaudeMd(deps, { tenantId: t.tenantId, ruleId: rule.id });
    expect(await open(t, [repo])).toHaveLength(2);
  });

  it("escopo: regra de projeto só olha os repositórios dele; a de repositório, só o próprio", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const crm = await project(t, "CRM");
    const a = await repository(t, pag, "acme/a", "h1");
    const b = await repository(t, crm, "acme/b", "h2");
    const { deps, reads } = setup({ "acme/a": CONFLICTING, "acme/b": CONFLICTING });
    const projectRule = await createRule(t, PUBLIC_RULE, { scopeType: "project", scopeId: pag });
    await checkRuleAgainstClaudeMd(deps, { tenantId: t.tenantId, ruleId: projectRule.id });
    expect(reads).toEqual(["acme/a"]);
    expect((await open(t, [a, b])).map((f) => f.repositoryId)).toEqual([a]);
  });

  it("regra inativa ou sem repositório com arquivo não chama o modelo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    await repository(t, pag, "acme/legacy", null);
    const rule = await createRule(t, PUBLIC_RULE);
    const { deps, judge } = setup({});
    expect(await checkRuleAgainstClaudeMd(deps, { tenantId: t.tenantId, ruleId: rule.id })).toEqual(
      { status: "skipped", reason: "no_repositories" },
    );
    await db.withTenant(t.tenantId, (tx) =>
      rulesRepo.setRuleStatus(tx, rule.id, { from: "active", to: "archived" }),
    );
    expect(await checkRuleAgainstClaudeMd(deps, { tenantId: t.tenantId, ruleId: rule.id })).toEqual(
      { status: "skipped", reason: "not_active" },
    );
    expect(
      await checkRuleAgainstClaudeMd(deps, { tenantId: t.tenantId, ruleId: uuidv7() }),
    ).toEqual({ status: "skipped", reason: "not_active" });
    expect(judge.calls).toHaveLength(0);
  });
});
