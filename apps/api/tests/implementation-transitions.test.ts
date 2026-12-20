// Feature 013: a ida a `implementing` (repositório, branch, saúde, ciclo) e a abertura dos gates pela rota de
// transições.
import { GATE_MESSAGES } from "@issue-pilot/contracts";
import { repositoriesRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  approved,
  branchOf,
  implementing,
  inGates,
  markTask,
  openGates,
  startImplementing,
} from "./gates-helpers.js";
import { implReview, moveThrough, resetFeedbackQueue } from "./feedback-helpers.js";
import { call, createTestApp, findIssue, seedIssue, type TestApp } from "./helpers.js";
import { healthyTenant, linkRepository, ok, reviewed, type SpecFixture } from "./spec-helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetFeedbackQueue(t));

const rowOf = async (f: SpecFixture, id: string) => (await findIssue(t.db, f.tenant.id, id))!;
const WRONG_STATE =
  "A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor.";

describe("→ implementing", () => {
  it("de spec_approved: grava a branch, zera a iteração e abre um ciclo", async () => {
    const f = await healthyTenant(t);
    const issue = await approved(t, f);
    t.workflowQueue.syncJobs.length = 0;
    const body = await ok(startImplementing(t, f, issue.externalKey));
    expect(body).toMatchObject({
      state: "implementing",
      branchName: branchOf(issue.externalKey),
      gateIteration: 0,
    });
    expect(await rowOf(f, issue.id)).toMatchObject({ gateCycle: 1, gateIteration: 0 });
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
  });

  it("de escalated: ciclo novo, contador zerado e a mesma branch; outra branch é recusada", async () => {
    const f = await healthyTenant(t);
    const issue = await inGates(t, f);
    await moveThrough(t, f, issue, ["escalated"]);
    const other = await startImplementing(t, f, issue.externalKey, {
      branchName: `fix/${issue.externalKey}`,
    });
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({
      code: "CONFLICT",
      message: `A tarefa ${issue.externalKey} já tem a branch ${branchOf(issue.externalKey)}.`,
    });
    await ok(startImplementing(t, f, issue.externalKey));
    expect(await rowOf(f, issue.id)).toMatchObject({ gateCycle: 2, gateIteration: 0 });
  });

  it("de outro estado: 409 com o texto da spec, antes de olhar o repositório", async () => {
    const f = await healthyTenant(t);
    for (const state of ["ready", "spec_generating", "done"] as const) {
      const issue = await seedIssue(t.db, f.tenant, "Pagamentos", state);
      const res = await startImplementing(t, f, issue.externalKey, {
        repositoryId: "018f4e7a-0000-7000-8000-000000000001",
      });
      expect(res.status, state).toBe(409);
      expect(res.body).toEqual({ code: "INVALID_TRANSITION", message: WRONG_STATE });
    }
    const review = await reviewed(t, f);
    expect((await startImplementing(t, f, review.externalKey)).body.message).toBe(WRONG_STATE);
  });

  it("de outro repositório do projeto: 409 citando o da spec (P7)", async () => {
    const f = await healthyTenant(t);
    const issue = await approved(t, f);
    const checkout = await linkRepository(t, f.tenant, "Pagamentos", "acme/checkout");
    const res = await startImplementing(t, f, issue.externalKey, { repositoryId: checkout });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: `A spec v1 de ${issue.externalKey} foi escrita para o repositório acme/payments. Rode /issue-pilot:dev nele.`,
    });
    expect((await rowOf(f, issue.id)).state).toBe("spec_approved");
  });

  it("repositório desvinculado e vinculado de novo (outro id): a spec continua implementável", async () => {
    const f = await healthyTenant(t);
    const issue = await approved(t, f);
    await ok(call(t.baseUrl, "DELETE", `/repositories/${f.repositoryId}`, { token: f.admin }), 204);
    const relinked = await linkRepository(t, f.tenant, "Pagamentos", "acme/payments");
    expect(relinked).not.toBe(f.repositoryId);
    await ok(startImplementing(t, f, issue.externalKey, { repositoryId: relinked }));
  });

  it("branch igual ao branch padrão do repositório: 400", async () => {
    const f = await healthyTenant(t);
    const issue = await approved(t, f);
    const branchName = `release/${issue.externalKey}`;
    const repositoryId = uuidv7();
    await t.db.withTenant(f.tenant.id, (tx) =>
      repositoriesRepo.insertRepository(tx, {
        id: repositoryId,
        tenantId: f.tenant.id,
        projectId: f.projectId,
        provider: "github",
        externalId: uuidv7(),
        fullName: "acme/release",
        defaultBranch: branchName,
      }),
    );
    const res = await startImplementing(t, f, issue.externalKey, { repositoryId, branchName });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(GATE_MESSAGES.invalidBranch(branchName, issue.externalKey));
    expect((await rowOf(f, issue.id)).state).toBe("spec_approved");
  });

  it("com pendência bloqueante: 422; sem repositório, sem branch ou com branch sem a chave: 400", async () => {
    const f = await healthyTenant(t);
    const issue = await approved(t, f);
    for (const over of [
      { repositoryId: undefined },
      { branchName: undefined },
      { branchName: "feat/pix" },
      { branchName: `feat/${issue.externalKey}1` },
      { branchName: `feat/${issue.externalKey} pix` },
      { branchName: `feat/${issue.externalKey}..pix` },
      { branchName: `-${issue.externalKey}` },
    ]) {
      const res = await startImplementing(t, f, issue.externalKey, over);
      expect(res.status, JSON.stringify(over)).toBe(400);
    }
    await ok(
      call(t.baseUrl, "PUT", `/projects/${f.projectId}/profile`, {
        token: f.admin,
        body: { testCommand: null },
      }),
    );
    const blocked = await startImplementing(t, f, issue.externalKey);
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe("CONFIG_INCOMPLETE");
    expect((await rowOf(f, issue.id)).state).toBe("spec_approved");
  });
});

describe("implementing → quality_check", () => {
  it("só com o delta vazio; abre a iteração", async () => {
    const f = await healthyTenant(t);
    const issue = await implementing(t, f);
    const early = await openGates(t, f, issue.externalKey);
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({
      code: "CONFLICT",
      message: "Ainda há tarefas do plano a executar: T-1, T-2.",
    });
    for (const code of ["T-1", "T-2"]) await ok(markTask(t, f, issue.externalKey, code));
    const opened = await ok(openGates(t, f, issue.externalKey));
    expect(opened).toMatchObject({ state: "quality_check", gateIteration: 1 });
  });
});

describe("impl_review → pr_draft", () => {
  it("não passa pela rota genérica: a aprovação do checkpoint 2 é da feature 014 (P5)", async () => {
    const f = await healthyTenant(t);
    const issue = await implReview(t, f);
    const res = await call(t.baseUrl, "POST", `/issues/${issue.externalKey}/transitions`, {
      token: f.dev,
      body: { to: "pr_draft" },
    });
    expect(res.status).toBe(403);
    expect((await rowOf(f, issue.id)).state).toBe("impl_review");
  });
});
