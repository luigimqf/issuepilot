// Feature 013 (RF-021): marcar tarefas do plano (`PATCH /issues/{issueKey}/plan-tasks/{code}`) e o delta do
// contexto.
import { issueContextSchema, planTaskSchema } from "@issue-pilot/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COMMIT,
  implementing,
  markTask,
  OTHER_COMMIT,
  startImplementing,
} from "./gates-helpers.js";
import { moveThrough, resetFeedbackQueue } from "./feedback-helpers.js";
import { call, createTestApp, eventsOf, findIssue, type TestApp } from "./helpers.js";
import { healthyTenant, ok, reviewed, save, task, versionBody } from "./spec-helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetFeedbackQueue(t));

describe("PATCH /issues/{issueKey}/plan-tasks/{code}", () => {
  it("conclui a tarefa com o commit; o evento sai do implementer em nome do dev", async () => {
    const f = await healthyTenant(t);
    const issue = await implementing(t, f);
    const res = await markTask(t, f, issue.externalKey, "T-1");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(planTaskSchema.parse(res.body)).toMatchObject({
      code: "T-1",
      status: "done",
      completedCommitSha: COMMIT,
      revertedAt: null,
    });
    // A mesma chamada de novo (resposta que se perdeu): 200, sem outro evento.
    expect((await markTask(t, f, issue.externalKey, "T-1")).status).toBe(200);
    const events = await eventsOf(t.db, f.tenant.id, "plan_task.completed");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      issueId: issue.id,
      actorType: "agent",
      actorId: "implementer",
      onBehalfOfUserId: f.tenant.users.dev!.id,
      payload: { code: "T-1", commitSha: COMMIT },
    });
  });

  it("recusas: 409 de situação e de estado, 400, 403 e 404", async () => {
    const f = await healthyTenant(t);
    const issue = await implementing(t, f);
    const key = issue.externalKey;
    const pending = await markTask(t, f, key, "T-1", { status: "reverted", commitSha: COMMIT });
    expect(pending.status).toBe(409);
    expect(pending.body).toMatchObject({
      code: "CONFLICT",
      message: "A tarefa T-1 não pode ser marcada agora: ela está pending.",
    });
    await ok(markTask(t, f, key, "T-1"));
    const other = await markTask(t, f, key, "T-1", { status: "done", commitSha: OTHER_COMMIT });
    expect(other.status).toBe(409);
    expect((await markTask(t, f, key, "T-9")).status).toBe(404);
    for (const body of [
      { status: "done" },
      { status: "done", commitSha: "xyz" },
      { status: "pending", commitSha: COMMIT },
    ]) {
      expect((await markTask(t, f, key, "T-2", body)).status, JSON.stringify(body)).toBe(400);
    }
    const as = (who: string) =>
      markTask(t, f, key, "T-2", undefined, { token: f.tenant.users[who]!.token });
    expect((await as("po")).status).toBe(403);
    expect((await as("devCrm")).status).toBe(404);

    await moveThrough(t, f, (await findIssue(t.db, f.tenant.id, issue.id))!, ["quality_check"]);
    const late = await markTask(t, f, key, "T-2");
    expect(late.status).toBe(409);
    expect(late.body.code).toBe("INVALID_TRANSITION");
  });
});

describe("delta da execução no contexto (P1)", () => {
  it("a invalidada só aparece se já tinha sido feita, e some depois de revertida", async () => {
    const f = await healthyTenant(t);
    const issue = await implementing(t, f);
    const key = issue.externalKey;
    const delta = async () => {
      const res = await ok(
        call(t.baseUrl, "GET", `/issues/${key}/context?repositoryId=${f.repositoryId}`, {
          token: f.dev,
        }),
      );
      return issueContextSchema.parse(res).pendingDelta.map((item) => item.code);
    };
    expect(await delta()).toEqual(["T-1", "T-2"]);
    await ok(markTask(t, f, key, "T-1"));
    expect(await delta()).toEqual(["T-2"]);

    // Escalada e spec refeita: T-1 (feita) e T-2 (nunca feita) são invalidadas; T-3 cobre os critérios.
    const row = (await findIssue(t.db, f.tenant.id, issue.id))!;
    await moveThrough(t, f, row, ["quality_check", "escalated", "spec_generating"]);
    await ok(
      save(
        t,
        f,
        key,
        versionBody(f, {
          baseVersion: 1,
          planTasks: [
            { code: "T-1", action: "invalidate" },
            { code: "T-2", action: "invalidate" },
            task("T-3", ["AC-1", "AC-2"]),
          ],
        }),
      ),
      201,
    );
    expect(await delta()).toEqual(["T-1", "T-3"]);
    await ok(
      call(t.baseUrl, "POST", `/issues/${key}/approvals`, {
        token: f.dev,
        body: { checkpoint: "plan", specVersion: 2 },
      }),
    );
    await ok(startImplementing(t, f, key));
    const reverted = await ok(
      markTask(t, f, key, "T-1", { status: "reverted", commitSha: OTHER_COMMIT }),
    );
    expect(reverted).toMatchObject({ status: "invalidated", revertedCommitSha: OTHER_COMMIT });
    expect(await delta()).toEqual(["T-3"]);
    expect(await eventsOf(t.db, f.tenant.id, "plan_task.reverted")).toHaveLength(1);
  });

  it("tarefa sem spec não tem plano: 404", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    expect((await markTask(t, f, "PAG-999999", "T-1")).status).toBe(404);
    expect((await markTask(t, f, issue.externalKey, "T-1")).status).toBe(409);
  });
});
