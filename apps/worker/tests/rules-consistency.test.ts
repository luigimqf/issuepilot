// T22/T23: fila `rules` do worker: checagem de consistência regra × regra e varredura diária das pendentes.
import { AiOutputError, fakeUsage, FakeRuleConsistencyJudge } from "@issue-pilot/ai";
import {
  aiUsageRepo,
  consistencyFindingsRepo,
  createDbClient,
  enterTenant,
  identityRepo,
  rulesRepo,
  type DbClient,
  type RuleView,
} from "@issue-pilot/db";
import {
  RULE_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_MAX_FAILURES,
  RULE_CONSISTENCY_SWEEP_JOB,
  RULES_QUEUE,
  type RuleConsistencyJobData,
} from "@issue-pilot/domain";
import type { Job } from "bullmq";
import { uuidv7 } from "uuidv7";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createQueues, type WorkerDeps } from "../src/queues.js";
import { errorName, sweepPendingRuleConsistency } from "../src/rules/consistency.js";

const CPF = "Logs devem incluir o CPF para rastreio";
const NO_PII = "Nunca registrar dados pessoais em logs";

let db: DbClient;
beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await db.close();
});
afterEach(() => vi.restoreAllMocks());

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
      email: `lead@${tenantId}.test`,
      name: "Tech Lead",
    });
  });
  return { tenantId, userId };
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
      description: `Descrição de ${title}.`,
      category: "compliance",
      severity: "blocker",
      createdBy: t.userId,
    }),
  );
}

/** Dependências da fila `rules`; as demais (integrações) não são usadas por ela. */
function rulesQueue(judge = new FakeRuleConsistencyJudge()) {
  const enqueued: RuleConsistencyJobData[] = [];
  const claudeMd: unknown[] = [];
  const deps = {
    db,
    ruleConsistency: judge,
    enqueueRuleConsistency: async (job: RuleConsistencyJobData) => {
      enqueued.push(job);
    },
    // Feature 008: a versão conferida (ou abandonada) encadeia a checagem do CLAUDE.md, coberta em
    // claude-md-consistency.test.ts.
    enqueueClaudeMdConsistency: async (job: unknown) => {
      claudeMd.push(job);
    },
  } as unknown as WorkerDeps;
  const queue = createQueues(deps).find((q) => q.name === RULES_QUEUE)!;
  const run = (name: string, data: unknown = {}) => queue.processor({ name, data } as Job);
  return { queue, run, judge, enqueued, claudeMd };
}

/** Linhas de log do worker (stdout e stderr), já interpretadas. */
function captureLogs() {
  const lines: Array<Record<string, unknown>> = [];
  const capture = (chunk: unknown) => {
    lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  vi.spyOn(process.stderr, "write").mockImplementation(capture);
  return lines;
}

describe("fila rules", () => {
  it("existe, com a varredura diária agendada às 04:30 UTC", () => {
    const { queue } = rulesQueue();
    expect(queue).toBeDefined();
    expect(queue.schedulers).toEqual([
      {
        id: RULE_CONSISTENCY_SWEEP_JOB,
        pattern: "30 4 * * *",
        jobName: RULE_CONSISTENCY_SWEEP_JOB,
      },
    ]);
  });
});

describe("job rules.consistency.check", () => {
  it("confere a regra do job: grava o achado, o consumo e a versão conferida", async () => {
    const t = await createTenant();
    const cpf = await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    const { run, judge } = rulesQueue();
    const logs = captureLogs();

    const result = await run(RULE_CONSISTENCY_CHECK_JOB, {
      tenantId: t.tenantId,
      ruleId: noPii.id,
      version: 1,
    });
    expect(result).toEqual({ status: "checked", version: 1, findings: 1, calls: 1 });
    expect(judge.calls).toHaveLength(1);

    const findings = await db.withTenant(t.tenantId, (tx) =>
      consistencyFindingsRepo.listOpenFindingsForRules(tx, [cpf.id]),
    );
    expect(findings).toHaveLength(1);
    expect(await db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx))).toHaveLength(1);

    // O log leva ids e contagens, nunca o texto das regras.
    const line = logs.find((l) => l.message === "consistência da regra conferida")!;
    expect(line).toMatchObject({ level: "info", ruleId: noPii.id, findings: 1, calls: 1 });
    expect(JSON.stringify(logs)).not.toContain("CPF");
    expect(JSON.stringify(logs)).not.toContain("dados pessoais");
  });

  it("job com dados inválidos é recusado sem chamar o juiz", async () => {
    const { run, judge } = rulesQueue();
    captureLogs();
    await expect(run(RULE_CONSISTENCY_CHECK_JOB, { ruleId: "x" })).rejects.toThrow(/inválid/);
    expect(judge.calls).toHaveLength(0);
  });

  it("erro do juiz propaga (o BullMQ tenta de novo) e o log não leva a mensagem do erro", async () => {
    const t = await createTenant();
    await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    const { run, judge } = rulesQueue();
    const logs = captureLogs();
    judge.failNext(new Error("401 chave sk-ant-secreta inválida"));

    await expect(
      run(RULE_CONSISTENCY_CHECK_JOB, { tenantId: t.tenantId, ruleId: noPii.id, version: 1 }),
    ).rejects.toThrow("401");
    const line = logs.find((l) => l.level === "error")!;
    expect(line).toMatchObject({
      message: "falha na checagem de consistência da regra",
      ruleId: noPii.id,
      error: "Error",
    });
    expect(JSON.stringify(logs)).not.toContain("sk-ant-secreta");
    const rule = await db.withTenant(t.tenantId, (tx) => rulesRepo.findRule(tx, noPii.id));
    expect(rule!.consistencyCheckedVersion).toBeNull();
  });

  it("no teto de respostas inutilizáveis do modelo, loga o aviso uma vez e a versão sai das pendências", async () => {
    const t = await createTenant();
    await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    const { run, judge, claudeMd } = rulesQueue();
    const logs = captureLogs();
    for (let i = 0; i < RULE_CONSISTENCY_MAX_FAILURES; i += 1) {
      // Só a desistência (a última falha) encadeia a comparação com o CLAUDE.md.
      expect(claudeMd).toEqual([]);
      judge.failNext(
        (input) =>
          new AiOutputError("refusal", "O modelo recusou a checagem de consistência.", [
            fakeUsage(input),
          ]),
      );
      await expect(
        run(RULE_CONSISTENCY_CHECK_JOB, { tenantId: t.tenantId, ruleId: noPii.id, version: 1 }),
      ).rejects.toBeInstanceOf(AiOutputError);
    }
    const warnings = logs.filter((l) => l.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      message: "checagem de consistência suspensa: respostas do modelo inutilizáveis",
      tenantId: t.tenantId,
      ruleId: noPii.id,
      version: 1,
      failures: RULE_CONSISTENCY_MAX_FAILURES,
      maxFailures: RULE_CONSISTENCY_MAX_FAILURES,
    });
    expect(logs.filter((l) => l.level === "error").map((l) => l.error)).toEqual(
      Array(RULE_CONSISTENCY_MAX_FAILURES).fill("AiOutputError"),
    );
    const records = await db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));
    expect(records).toHaveLength(RULE_CONSISTENCY_MAX_FAILURES);

    // Spec 008 (T44): a regra que desiste do regra × regra ainda é comparada com o CLAUDE.md, uma vez.
    const job = { tenantId: t.tenantId, ruleId: noPii.id, version: 1 };
    expect(claudeMd).toEqual([job]);
    expect(await run(RULE_CONSISTENCY_CHECK_JOB, job)).toEqual({
      status: "skipped",
      reason: "gave_up",
    });
    expect(claudeMd).toEqual([job]);

    // A varredura não reenvia a versão no teto.
    const sweep = rulesQueue();
    await sweep.run(RULE_CONSISTENCY_SWEEP_JOB);
    const mine = sweep.enqueued.filter((job) => job.tenantId === t.tenantId);
    expect(mine.map((job) => job.ruleId)).not.toContain(noPii.id);
    // A outra regra do tenant, nunca conferida, continua pendente.
    expect(mine.map((job) => job.ruleId)).toHaveLength(1);
  });

  it("o nome de um erro agregado traz o nome de cada erro, nunca a mensagem", () => {
    const aggregate = new AggregateError(
      [new AiOutputError("refusal", "x"), new Error("Failed query: email@exemplo.com")],
      "Falha na checagem de consistência e ao gravar o consumo de IA.",
    );
    expect(errorName(aggregate)).toBe("AggregateError(AiOutputError, Error)");
    expect(errorName("texto")).toBe("erro");
  });

  it("job desconhecido na fila só loga", async () => {
    const { run, judge } = rulesQueue();
    const logs = captureLogs();
    await expect(run("rules.outro")).resolves.toBeUndefined();
    expect(logs).toContainEqual(
      expect.objectContaining({ level: "warn", queue: RULES_QUEUE, job: "rules.outro" }),
    );
    expect(judge.calls).toHaveLength(0);
  });
});

describe("job rules.consistency.sweep (diário)", () => {
  it("reenfileira só as regras ativas com versão pendente, com a versão atual", async () => {
    const t = await createTenant();
    const pending = await createRule(t, "Pendente");
    const checked = await createRule(t, "Conferida");
    const archived = await createRule(t, "Arquivada");
    const stale = await createRule(t, "Conferida na versão anterior");
    await db.withTenant(t.tenantId, async (tx) => {
      await rulesRepo.markConsistencyChecked(tx, checked.id, 1);
      await rulesRepo.setRuleStatus(tx, archived.id, { from: "active", to: "archived" });
      await rulesRepo.markConsistencyChecked(tx, stale.id, 1);
      await rulesRepo.addRuleVersion(tx, stale.id, {
        versionId: uuidv7(),
        title: "Conferida na versão anterior",
        description: "Mudou.",
        category: "compliance",
        severity: "blocker",
        createdBy: t.userId,
      });
    });

    const { run, enqueued } = rulesQueue();
    const logs = captureLogs();
    const summary = (await run(RULE_CONSISTENCY_SWEEP_JOB)) as {
      tenants: number;
      enqueued: number;
      errors: number;
    };

    // O banco de teste guarda outros tenants: confere só os jobs deste.
    const mine = enqueued.filter((job) => job.tenantId === t.tenantId);
    expect(mine).toHaveLength(2);
    expect(mine).toContainEqual({ tenantId: t.tenantId, ruleId: pending.id, version: 1 });
    expect(mine).toContainEqual({ tenantId: t.tenantId, ruleId: stale.id, version: 2 });
    expect(summary.enqueued).toBe(enqueued.length);
    expect(summary.tenants).toBeGreaterThanOrEqual(1);

    // O resumo logado traz só contagens.
    const line = logs.find((l) => l.message === "varredura de consistência das regras")!;
    expect(Object.keys(line).sort()).toEqual(
      ["enqueued", "errors", "level", "message", "service", "tenants", "time"].sort(),
    );
  });

  it("tenant sem pendência não entra; falha num tenant não interrompe os outros", async () => {
    const quiet = await createTenant();
    const done = await createRule(quiet, "Conferida");
    await db.withTenant(quiet.tenantId, (tx) => rulesRepo.markConsistencyChecked(tx, done.id, 1));
    const first = await createTenant();
    const second = await createTenant();
    await createRule(first, "Pendente no primeiro");
    await createRule(second, "Pendente no segundo");

    const enqueued: RuleConsistencyJobData[] = [];
    const failures: string[] = [];
    const summary = await sweepPendingRuleConsistency(
      {
        db,
        enqueueRuleConsistency: async (job) => {
          if (job.tenantId === first.tenantId) throw new Error("Redis fora");
          enqueued.push(job);
        },
      },
      (tenantId) => failures.push(tenantId),
    );
    expect(enqueued.map((job) => job.tenantId)).toContain(second.tenantId);
    expect(enqueued.map((job) => job.tenantId)).not.toContain(quiet.tenantId);
    expect(failures).toContain(first.tenantId);
    expect(summary.errors).toBeGreaterThanOrEqual(1);
  });
});
