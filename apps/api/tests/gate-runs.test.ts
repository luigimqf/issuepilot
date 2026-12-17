// Feature 013 (RF-022; ADR-0017): registro dos quality gates e a decisão do servidor com os quatro resultados.
import {
  GATE_AGENTS,
  GATE_MESSAGES,
  gateRunRecordedSchema,
  issueStatusSchema,
} from "@issue-pilot/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COMMIT,
  coverage,
  implementing,
  inGates,
  listRuns,
  openGates,
  OTHER_COMMIT,
  record,
  recordAll,
  startImplementing,
} from "./gates-helpers.js";
import { resetFeedbackQueue } from "./feedback-helpers.js";
import { call, createTestApp, eventsOf, findIssue, type TestApp } from "./helpers.js";
import { healthyTenant, ok, type SpecFixture } from "./spec-helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetFeedbackQueue(t));

const rowOf = async (f: SpecFixture, id: string) => (await findIssue(t.db, f.tenant.id, id))!;
const failed = (summary = "2 testes falharam.") => ({ result: "failed", summary });
const gateTransitions = async (f: SpecFixture, issueId: string) =>
  (await eventsOf(t.db, f.tenant.id, "issue.transitioned")).filter(
    (event) =>
      event.issueId === issueId && (event.payload as { trigger?: string }).trigger === "gates",
  );
const setLimit = (f: SpecFixture, gateIterationLimit: number) =>
  ok(call(t.baseUrl, "PATCH", "/tenant", { token: f.admin, body: { gateIterationLimit } }));

describe("registro de um gate", () => {
  it("grava o resultado e o evento, sem mudar o estado antes do quarto", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    const secret = "ghp_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ";
    const body = await ok(
      record(t, f, issue.externalKey, "code_reviewer", {
        summary: `Há um token ${secret} no diff.`,
        findings: [
          { severity: "minor", file: "src/pix.ts", line: 12, message: `Token ${secret}` },
          { severity: "minor", message: "Nome pouco claro." },
        ],
      }),
      201,
    );
    const parsed = gateRunRecordedSchema.parse(body);
    expect(parsed.gateRun).toMatchObject({
      agent: "code_reviewer",
      result: "passed",
      cycle: 1,
      iteration: 1,
      blocking: true,
      commitSha: COMMIT,
    });
    expect(parsed.issue.state).toBe("quality_check");
    // O segredo não chega ao banco nem ao evento.
    expect(JSON.stringify(await listRuns(t, f, issue.externalKey))).not.toContain(secret);
    expect(parsed.gateRun.summary).toContain("[segredo removido]");
    const [event] = await eventsOf(t.db, f.tenant.id, "gate.recorded");
    expect(event).toMatchObject({
      actorType: "agent",
      actorId: "code-reviewer",
      onBehalfOfUserId: f.tenant.users.dev!.id,
      specVersion: 1,
      payload: {
        agent: "code_reviewer",
        result: "passed",
        cycle: 1,
        iteration: 1,
        commitSha: COMMIT,
        findings: { critical: 0, major: 0, minor: 2, info: 0 },
      },
    });
    expect(JSON.stringify(event!.payload)).not.toContain("Nome pouco claro");
  });

  it("409: fora de quality_check, versão, iteração e gate repetido", async () => {
    const f = await healthyTenant(t);
    const early = await implementing(t, f);
    const before = await record(t, f, early.externalKey, "test_runner");
    expect(before.status).toBe(409);
    expect(before.body).toMatchObject({
      code: "INVALID_TRANSITION",
      message: GATE_MESSAGES.gatesClosed(early.externalKey, "implementing"),
    });

    const issue = await inGates(t, f);
    const key = issue.externalKey;
    const stale = await record(t, f, key, "test_runner", { specVersion: 2 });
    expect([stale.status, stale.body.code]).toEqual([409, "STALE_SPEC_VERSION"]);
    const iteration = await record(t, f, key, "test_runner", { iteration: 2 });
    expect([iteration.status, iteration.body.code]).toEqual([409, "CONFLICT"]);
    await ok(record(t, f, key, "test_runner"), 201);
    const repeated = await record(t, f, key, "test_runner", failed());
    expect(repeated.status).toBe(409);
    expect(repeated.body).toMatchObject({
      code: "CONFLICT",
      message: "O test-runner já foi registrado nesta iteração.",
    });
    expect((await listRuns(t, f, key)).body.data).toHaveLength(1);
  });

  it("400: corpo inválido e resultado que contradiz os achados", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    const key = issue.externalKey;
    const critical = [{ severity: "critical", message: "Fere o CLAUDE.md." }];
    const cases = [
      ["test_runner", { commitSha: "xyz" }],
      ["test_runner", { summary: "" }],
      ["test_runner", { finishedAt: "2026-12-16T11:59:59.000Z" }],
      ["code_reviewer", { findings: critical }],
      ["security_auditor", { findings: critical }],
      ["acceptance_verifier", { findings: coverage().slice(1) }],
      ["acceptance_verifier", { findings: coverage(["AC-2"]) }],
    ] as const;
    for (const [agent, over] of cases) {
      const res = await record(t, f, key, agent, over);
      expect(res.status, `${agent} ${JSON.stringify(over)}`).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    }
    expect((await record(t, f, key, "acceptance_verifier", { findings: [] })).body.message).toBe(
      "Falta o item do critério AC-1. Falta o item do critério AC-2.",
    );
    expect((await listRuns(t, f, key)).body.data).toEqual([]);
  });

  it("403 sem pipeline.execute; 404 de projeto que o usuário não enxerga, também na leitura", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    const as = (who: string) =>
      record(t, f, issue.externalKey, "test_runner", {}, { token: f.tenant.users[who]!.token });
    expect((await as("po")).status).toBe(403);
    expect((await as("devCrm")).status).toBe(404);
    const list = (who: string) => listRuns(t, f, issue.externalKey, "", f.tenant.users[who]!.token);
    expect((await list("po")).status).toBe(200);
    expect((await list("devCrm")).status).toBe(404);
    expect((await listRuns(t, f, issue.externalKey, "?iteration=0")).status).toBe(400);
  });
});

describe("decisão com os quatro gates", () => {
  it("todos passam → impl_review, do sistema, com sincronização", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    t.workflowQueue.syncJobs.length = 0;
    expect((await recordAll(t, f, issue.externalKey)).state).toBe("impl_review");
    const [event] = await gateTransitions(f, issue.id);
    expect(event).toMatchObject({
      fromState: "quality_check",
      toState: "impl_review",
      actorType: "system",
      payload: { trigger: "gates", iteration: 1, limit: 3, reason: "passed" },
    });
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
    expect(t.workflowQueue.commentJobs).toEqual([]);
  });

  it("falha abaixo do limite → implementing; a próxima iteração é a 2", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    const after = await recordAll(t, f, issue.externalKey, { test_runner: failed() });
    expect(after).toMatchObject({ state: "implementing", gateIteration: 1 });
    expect((await ok(openGates(t, f, issue.externalKey))).gateIteration).toBe(2);
    expect((await recordAll(t, f, issue.externalKey, {}, { iteration: 2 })).state).toBe(
      "impl_review",
    );
  });

  it("limite estourado → escalated, com o que falhou em cada iteração no comentário", async () => {
    const f = await healthyTenant(t);
    await setLimit(f, 2);
    const issue = await inGates(t, f);
    const key = issue.externalKey;
    await recordAll(t, f, key, { test_runner: failed("Falhou na primeira.") });
    await ok(openGates(t, f, key));
    const after = await recordAll(
      t,
      f,
      key,
      { security_auditor: failed("Segredo no commit.") },
      { iteration: 2 },
    );
    expect(after.state).toBe("escalated");
    const name = (
      await ok(call<{ user: { name: string } }>(t.baseUrl, "GET", "/me", { token: f.dev }))
    ).user.name;
    expect(t.workflowQueue.commentJobs).toHaveLength(1);
    expect(t.workflowQueue.commentJobs[0]).toMatchObject({
      issueId: issue.id,
      awaitsRequestEvent: true,
      body: [
        `Os quality gates falharam 2 vezes e a tarefa foi escalada para ${name}.`,
        "Iteração 1, test-runner: falhou. Falhou na primeira.",
        "Iteração 2, security-auditor: falhou. Segredo no commit.",
      ].join("\n"),
    });
    const [requested] = await eventsOf(t.db, f.tenant.id, "issue.comment_requested");
    expect(requested!.payload).toMatchObject({ reason: "escalated" });
    expect((await gateTransitions(f, issue.id)).at(-1)!.payload).toMatchObject({
      reason: "limit_reached",
      limit: 2,
    });

    // Retomada: ciclo novo; o relatório e a contagem recomeçam, e o ciclo anterior continua consultável.
    await ok(startImplementing(t, f, key));
    expect((await listRuns(t, f, key)).body.data).toEqual([]);
    expect((await listRuns(t, f, key, "?cycle=1")).body.data).toHaveLength(8);
    expect((await listRuns(t, f, key, "?cycle=1&iteration=2")).body.data).toHaveLength(4);
  });

  it("limite 1: a primeira falha escala", async () => {
    const f = await healthyTenant(t);
    await setLimit(f, 1);
    const issue = await inGates(t, f);
    expect((await recordAll(t, f, issue.externalKey, { test_runner: failed() })).state).toBe(
      "escalated",
    );
  });

  it("error escala na primeira iteração, mesmo com outra falha (P3)", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    const after = await recordAll(t, f, issue.externalKey, {
      test_runner: failed(),
      security_auditor: { result: "error", summary: "Instale o gitleaks." },
    });
    expect(after.state).toBe("escalated");
    expect(t.workflowQueue.commentJobs[0]!.body).toContain(
      "O gate security-auditor não pôde rodar",
    );
    expect((await gateTransitions(f, issue.id)).at(-1)!.payload).toMatchObject({
      reason: "gate_error",
    });
  });

  it("commit novo no meio: os resultados antigos deixam de contar, sem gastar iteração", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    const key = issue.externalKey;
    await ok(record(t, f, key, "test_runner", failed()), 201);
    const common = { commitSha: OTHER_COMMIT };
    await ok(record(t, f, key, "test_runner", common), 201);
    await ok(record(t, f, key, "code_reviewer", common), 201);
    const third = await ok(record(t, f, key, "security_auditor", common), 201);
    expect(third.issue.state).toBe("quality_check");
    const last = await ok(record(t, f, key, "acceptance_verifier", common), 201);
    expect(last.issue).toMatchObject({ state: "impl_review", gateIteration: 1 });
  });

  it("o comentário da escalada não cita o resultado de um commit que deixou de contar", async () => {
    const f = await healthyTenant(t);
    await setLimit(f, 1);
    const issue = await inGates(t, f);
    const key = issue.externalKey;
    await ok(record(t, f, key, "test_runner", failed("Falha já corrigida.")), 201);
    const after = await recordAll(
      t,
      f,
      key,
      { code_reviewer: failed("Fere o CLAUDE.md.") },
      { commitSha: OTHER_COMMIT },
    );
    expect(after.state).toBe("escalated");
    const { body } = t.workflowQueue.commentJobs[0]!;
    expect(body).toContain("Iteração 1, code-reviewer: falhou. Fere o CLAUDE.md.");
    expect(body).not.toContain("Falha já corrigida.");
  });

  it("dois gates ao mesmo tempo no fim: uma decisão só", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    const key = issue.externalKey;
    await ok(record(t, f, key, "test_runner"), 201);
    await ok(record(t, f, key, "acceptance_verifier"), 201);
    const results = await Promise.all([
      record(t, f, key, "code_reviewer"),
      record(t, f, key, "security_auditor"),
    ]);
    expect(results.map((res) => res.status)).toEqual([201, 201]);
    expect((await rowOf(f, issue.id)).state).toBe("impl_review");
    expect(await gateTransitions(f, issue.id)).toHaveLength(1);
  });

  it("fila do comentário fora: 503 e nada gravado; a repetição funciona", async () => {
    const f = await healthyTenant(t);
    await setLimit(f, 1);
    const issue = await inGates(t, f);
    const key = issue.externalKey;
    for (const agent of GATE_AGENTS.slice(0, 3)) {
      await ok(record(t, f, key, agent, agent === "test_runner" ? failed() : {}), 201);
    }
    t.workflowQueue.failComments = true;
    expect((await record(t, f, key, "acceptance_verifier")).status).toBe(503);
    expect((await rowOf(f, issue.id)).state).toBe("quality_check");
    expect((await listRuns(t, f, key)).body.data).toHaveLength(3);
    t.workflowQueue.failComments = false;
    const again = await ok(record(t, f, key, "acceptance_verifier"), 201);
    expect(again.issue.state).toBe("escalated");
  });
});

describe("GET /issues/{issueKey}/status com gates", () => {
  it("gates pendentes, execuções do ciclo e a branch", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    const key = issue.externalKey;
    const status = async () =>
      issueStatusSchema.parse(
        await ok(call(t.baseUrl, "GET", `/issues/${key}/status`, { token: f.dev })),
      );
    expect(await status()).toMatchObject({
      branchName: issue.branchName,
      gateIteration: 1,
      pendingGates: [...GATE_AGENTS],
      lastGateRuns: [],
    });
    await ok(record(t, f, key, "test_runner"), 201);
    await ok(record(t, f, key, "code_reviewer"), 201);
    const partial = await status();
    expect(partial.pendingGates).toEqual(["security_auditor", "acceptance_verifier"]);
    expect(partial.lastGateRuns!.map((run) => run.agent)).toEqual(["test_runner", "code_reviewer"]);
    await ok(record(t, f, key, "security_auditor", failed()), 201);
    await ok(record(t, f, key, "acceptance_verifier"), 201);
    const after = await status();
    expect(after).toMatchObject({ state: "implementing", pendingGates: [] });
    expect(after.lastGateRuns).toHaveLength(4);
  });
});
