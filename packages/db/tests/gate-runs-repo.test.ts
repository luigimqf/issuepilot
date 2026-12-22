// Repositório de execuções de gate e o que a 013 muda em tarefas e no plano, contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDbClient,
  gateRunsRepo,
  identityRepo,
  issuesRepo,
  projectsRepo,
  specsRepo,
  type DbClient,
  type IssueRow,
} from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;
const tenantId = randomUUID();
const userId = randomUUID();
const projectId = randomUUID();
const USER = { actorType: "user" as const, actorId: userId };

beforeAll(async () => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
  const slug = `t-${tenantId.slice(0, 8)}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${tenantId}, ${`Tenant ${slug}`}, ${slug}, ${`org_${tenantId}`})`),
  );
  await client.withTenant(tenantId, async (tx) => {
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `ana-${slug}@exemplo.com`,
      name: "Ana",
    });
    await projectsRepo.insertProject(tx, { id: projectId, tenantId, name: "Pagamentos" });
  });
});

afterAll(async () => {
  await client.close();
});

let n = 0;
async function seedIssue(state: IssueRow["state"]): Promise<IssueRow> {
  n += 1;
  return client.withTenant(tenantId, (tx) =>
    issuesRepo.insertIssue(tx, {
      id: randomUUID(),
      tenantId,
      projectId,
      externalProvider: "jira",
      externalId: randomUUID(),
      externalKey: `PAG-${n}`,
      externalUrl: `https://acme.atlassian.net/browse/PAG-${n}`,
      title: `Tarefa ${n}`,
      issueType: "feature",
      state,
    }),
  );
}

type Insert = Parameters<typeof gateRunsRepo.insertGateRun>[1];
const gateRun = (issueId: string, over: Partial<Insert> = {}): Insert => ({
  id: randomUUID(),
  tenantId,
  issueId,
  specVersion: 1,
  cycle: 1,
  iteration: 1,
  agent: "test_runner",
  result: "passed",
  blocking: true,
  summary: "Tudo certo.",
  findings: [{ severity: "minor", message: "Nome pouco claro.", file: "src/a.ts", line: 3 }],
  commitSha: "abc1234",
  startedAt: new Date("2026-12-16T12:00:00Z"),
  finishedAt: new Date("2026-12-16T12:01:00Z"),
  ...over,
});

describe("gateRunsRepo", () => {
  it("grava e lista em ordem de gravação, por ciclo e iteração", async () => {
    const issue = await seedIssue("quality_check");
    await client.withTenant(tenantId, async (tx) => {
      // Duas gravações na mesma transação mantêm a ordem (o relógio da transação não anda).
      await gateRunsRepo.insertGateRun(tx, gateRun(issue.id));
      await gateRunsRepo.insertGateRun(tx, gateRun(issue.id, { agent: "code_reviewer" }));
      await gateRunsRepo.insertGateRun(tx, gateRun(issue.id, { iteration: 2 }));
      await gateRunsRepo.insertGateRun(tx, gateRun(issue.id, { cycle: 2 }));
    });
    const list = (filter: { cycle?: number; iteration?: number }) =>
      client.withTenant(tenantId, (tx) => gateRunsRepo.listGateRuns(tx, issue.id, filter));
    const first = await list({ cycle: 1 });
    expect(first.map((row) => [row.iteration, row.agent])).toEqual([
      [1, "test_runner"],
      [1, "code_reviewer"],
      [2, "test_runner"],
    ]);
    expect(first[0]!.findings).toEqual(gateRun(issue.id).findings);
    expect(await list({ cycle: 1, iteration: 2 })).toHaveLength(1);
    expect(await list({})).toHaveLength(4);
  });

  // Feature 015: o detalhe de `gate.recorded` na auditoria acha a execução pelos dados do evento.
  it("acha a execução de um evento pelo gate, ciclo, iteração e commit", async () => {
    const issue = await seedIssue("quality_check");
    await client.withTenant(tenantId, async (tx) => {
      await gateRunsRepo.insertGateRun(tx, gateRun(issue.id, { summary: "Primeiro commit." }));
      await gateRunsRepo.insertGateRun(
        tx,
        gateRun(issue.id, { commitSha: "def5678", summary: "Segundo commit." }),
      );
      await gateRunsRepo.insertGateRun(tx, gateRun(issue.id, { agent: "code_reviewer" }));
    });
    const find = (over: Partial<Parameters<typeof gateRunsRepo.findGateRun>[1]>) =>
      client.withTenant(tenantId, (tx) =>
        gateRunsRepo.findGateRun(tx, {
          issueId: issue.id,
          agent: "test_runner",
          cycle: 1,
          iteration: 1,
          commitSha: "abc1234",
          ...over,
        }),
      );
    expect((await find({}))?.summary).toBe("Primeiro commit.");
    expect((await find({ commitSha: "def5678" }))?.summary).toBe("Segundo commit.");
    expect((await find({ agent: "code_reviewer" }))?.agent).toBe("code_reviewer");
    expect(await find({ iteration: 2 })).toBeNull();
    expect(await find({ issueId: (await seedIssue("quality_check")).id })).toBeNull();
  });

  it("o mesmo gate, commit e iteração só entra uma vez; outro commit entra", async () => {
    const issue = await seedIssue("quality_check");
    const insert = (over: Partial<Insert> = {}) =>
      client.withTenant(tenantId, (tx) => gateRunsRepo.insertGateRun(tx, gateRun(issue.id, over)));
    expect(await insert()).not.toBeNull();
    expect(await insert({ result: "failed" })).toBeNull();
    expect(await insert({ commitSha: "def5678" })).not.toBeNull();
  });
});

describe("applyTransition: iteração, ciclo e branch (feature 013)", () => {
  const apply = (
    issue: IssueRow,
    to: IssueRow["state"],
    effects: Parameters<typeof issuesRepo.applyTransition>[1]["effects"],
    branchName?: string,
  ) =>
    client.withTenant(tenantId, (tx) =>
      issuesRepo.applyTransition(tx, { issue, to, effects, actor: USER, payload: {}, branchName }),
    );

  it("zerar abre um ciclo novo; abrir os gates sobe a iteração; a branch fica", async () => {
    const approved = await seedIssue("spec_approved");
    const started = await apply(
      approved,
      "implementing",
      { resetGateIteration: true },
      "feat/PAG-1-pix",
    );
    expect(started).toMatchObject({ gateIteration: 0, gateCycle: 1, branchName: "feat/PAG-1-pix" });
    const gates = await apply(started!, "quality_check", { startGateIteration: true });
    expect(gates).toMatchObject({ gateIteration: 1, gateCycle: 1, branchName: "feat/PAG-1-pix" });
    const back = await apply(gates!, "implementing", {});
    expect(back).toMatchObject({ gateIteration: 1, gateCycle: 1 });
    const again = await apply(back!, "quality_check", { startGateIteration: true });
    expect(again!.gateIteration).toBe(2);
    const escalated = await apply(again!, "escalated", {});
    const resumed = await apply(escalated!, "implementing", { resetGateIteration: true });
    expect(resumed).toMatchObject({ gateIteration: 0, gateCycle: 2 });
  });
});

describe("tarefas do plano (feature 013)", () => {
  async function seedPlan() {
    const issue = await seedIssue("implementing");
    const base = {
      specId: randomUUID(),
      tenantId,
      issueId: issue.id,
      repositoryId: randomUUID(),
      contentMd: "# Spec",
      planJson: {},
      contentSha256: "a".repeat(64),
      acceptanceCriteria: [{ code: "AC-1", text: "x" }],
      sources: { ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc" },
      createdBy: userId,
    };
    const task = (code: string) => ({
      id: randomUUID(),
      code,
      description: code,
      coversAcceptanceCriteria: ["AC-1"],
      expectedTests: null,
    });
    const saved = await client.withTenant(tenantId, (tx) =>
      specsRepo.insertSpecVersion(tx, {
        ...base,
        versionId: randomUUID(),
        baseVersion: 0,
        addedTasks: [task("T-1"), task("T-2")],
        invalidatedCodes: [],
      }),
    );
    const invalidate = (baseVersion: number, codes: string[]) =>
      client.withTenant(tenantId, (tx) =>
        specsRepo.insertSpecVersion(tx, {
          ...base,
          versionId: randomUUID(),
          baseVersion,
          addedTasks: [],
          invalidatedCodes: codes,
        }),
      );
    return { specId: saved!.spec.id, invalidate };
  }
  const complete = (specId: string, code: string, commitSha = "abc1234") =>
    client.withTenant(tenantId, (tx) => specsRepo.completePlanTask(tx, specId, code, commitSha));
  const revert = (specId: string, code: string, commitSha = "def5678") =>
    client.withTenant(tenantId, (tx) => specsRepo.revertPlanTask(tx, specId, code, commitSha));

  it("conclui só a pendente, com data e commit", async () => {
    const { specId } = await seedPlan();
    expect(await complete(specId, "T-1")).toMatchObject({
      status: "done",
      completedCommitSha: "abc1234",
      completedAt: expect.any(Date),
    });
    expect(await complete(specId, "T-1", "fff0000")).toBeNull();
    expect(await complete(specId, "T-9")).toBeNull();
  });

  it("registra a reversão só da invalidada que já tinha sido concluída, uma vez", async () => {
    const { specId, invalidate } = await seedPlan();
    await complete(specId, "T-1");
    expect(await revert(specId, "T-1")).toBeNull();
    await invalidate(1, ["T-1", "T-2"]);
    expect(await revert(specId, "T-1")).toMatchObject({
      status: "invalidated",
      completedCommitSha: "abc1234",
      revertedCommitSha: "def5678",
      revertedAt: expect.any(Date),
    });
    expect(await revert(specId, "T-1", "fff0000")).toBeNull();
    expect(await revert(specId, "T-2")).toBeNull();
    expect(await complete(specId, "T-2")).toBeNull();
  });
});
