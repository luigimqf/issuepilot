// Feature 012 (RF-020): mudanças de escopo e a decisão do PO (ou do Tech Lead, se o tenant permitir) na tela
// Aprovações pendentes. A resolução pela edição no Jira é da entrada (worker; apps/worker/tests).
import {
  FEEDBACK_MESSAGES,
  scopeChangeListSchema,
  scopeChangeSchema,
} from "@issue-pilot/contracts";
import { scopeChangesRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, createTestApp, findIssue, type TestApp } from "./helpers.js";
import {
  decideScopeChange,
  healthyTenant,
  implReview,
  issueEvents,
  listFeedback,
  ok,
  resetFeedbackQueue,
  reviewed,
  scopeChanged,
  setDor,
  type SpecFixture,
} from "./feedback-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetFeedbackQueue(t));

const token = (f: SpecFixture, user: string) => f.tenant.users[user]!.token;
const stateOf = async (f: SpecFixture, issueId: string) =>
  (await findIssue(t.db, f.tenant.id, issueId))!.state;
const feedbackOf = async (f: SpecFixture, key: string, id: string) =>
  (await ok(listFeedback(t, f, key))).data.find((item) => item.id === id)!;

const allowTechLead = (f: SpecFixture, value: "po_only" | "po_or_tech_lead") =>
  ok(
    call(t.baseUrl, "PATCH", "/tenant", {
      token: token(f, "admin"),
      body: { scopeChangeApprover: value },
    }),
  );

/** Tarefa em needs_info por uma mudança de escopo pendente, com a DoR passando. */
async function pendingChange(f: SpecFixture, from: "plan" | "implementation" = "plan") {
  const issue = from === "plan" ? await reviewed(t, f) : await implReview(t, f);
  const feedback = await scopeChanged(t, f, issue.externalKey);
  await setDor(t, f, issue.id, "passed");
  t.workflowQueue.commentJobs.length = 0;
  t.workflowQueue.syncJobs.length = 0;
  return { issue, feedback, change: feedback.scopeChange! };
}

describe("GET /scope-changes", () => {
  const list = (userToken: string, query = "") =>
    call<{ data: Array<{ id: string; status: string }>; code?: string }>(
      t.baseUrl,
      "GET",
      `/scope-changes${query}`,
      { token: userToken },
    );

  it("lista para o PO; o Tech Lead só quando o tenant permite", async () => {
    const f = await healthyTenant(t);
    const first = await pendingChange(f);
    const second = await pendingChange(f);
    await ok(decideScopeChange(t, second.change.id, token(f, "po"), "rejected"));
    const res = await list(token(f, "po"));
    expect(res.status).toBe(200);
    const { data } = scopeChangeListSchema.parse(res.body);
    expect(data.map((item) => item.id)).toEqual([first.change.id, second.change.id]);
    const pending = await ok(list(token(f, "po"), "?status=pending"));
    expect(pending.data.map((item) => item.id)).toEqual([first.change.id]);
    const rejected = await ok(list(token(f, "po"), "?status=rejected"));
    expect(rejected.data.map((item) => item.id)).toEqual([second.change.id]);

    for (const user of ["lead", "admin", "dev", "auditor"]) {
      const denied = await list(token(f, user));
      expect(denied.status, user).toBe(403);
      expect(denied.body.code).toBe("FORBIDDEN");
    }
    await allowTechLead(f, "po_or_tech_lead");
    expect((await ok(list(token(f, "lead"), "?status=pending"))).data.map((i) => i.id)).toEqual([
      first.change.id,
    ]);
    // Tech Lead de outro projeto passa a ter a permissão, mas não vê as mudanças deste.
    expect((await ok(list(token(f, "leadCrm")))).data).toEqual([]);
    expect((await list(token(f, "po"), "?status=requested")).status).toBe(400);
    expect((await call(t.baseUrl, "GET", "/scope-changes")).status).toBe(401);
  });
});

describe("POST /scope-changes/{scopeChangeId}/decision", () => {
  it("o PO aprova: a tarefa volta a ready e o feedback fica liberado para o próximo /issue-pilot:spec", async () => {
    const f = await healthyTenant(t);
    const { issue, feedback, change } = await pendingChange(f);
    const po = f.tenant.users.po!;
    const res = await decideScopeChange(t, change.id, po.token, "approved");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = scopeChangeSchema.parse(res.body);
    expect(body).toMatchObject({ id: change.id, status: "approved", note: null });
    expect(body.decidedBy).toMatchObject({ id: po.id, name: po.name });
    expect(body.decidedAt).not.toBeNull();
    expect(await stateOf(f, issue.id)).toBe("ready");
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
    // A decisão não comenta no Jira (a spec só pede o registro) nem escreve spec.
    expect(t.workflowQueue.commentJobs).toEqual([]);

    const [decided] = await issueEvents(t, f, "scope_change.decided", issue.id);
    expect(decided).toMatchObject({ actorType: "user", actorId: po.id });
    expect(decided!.payload).toEqual({
      scopeChangeId: change.id,
      feedbackId: feedback.id,
      status: "approved",
      hasNote: false,
    });
    const transitions = await issueEvents(t, f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)).toMatchObject({
      fromState: "needs_info",
      toState: "ready",
      actorType: "user",
      actorId: po.id,
      payload: { trigger: "scope_decision", scopeChangeId: change.id },
    });
    expect(await feedbackOf(f, issue.externalKey, feedback.id)).toMatchObject({
      outcome: "scope_change",
      pendingApplication: true,
    });
  });

  it.each([
    ["plan", "spec_review"],
    ["implementation", "impl_review"],
  ] as const)(
    "o PO recusa com nota (checkpoint %s): a tarefa volta a %s, com a spec como estava, e o feedback não é aplicado",
    async (checkpoint, returnState) => {
      const f = await healthyTenant(t);
      const { issue, feedback, change } = await pendingChange(f, checkpoint);
      const po = f.tenant.users.po!;
      const body = await ok(
        decideScopeChange(t, change.id, po.token, "rejected", " o e-mail é exigência legal "),
      );
      expect(body).toMatchObject({ status: "rejected", note: "o e-mail é exigência legal" });
      expect(await stateOf(f, issue.id)).toBe(returnState);
      expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
      expect(t.workflowQueue.commentJobs).toEqual([]);
      const current = await feedbackOf(f, issue.externalKey, feedback.id);
      expect(current).toMatchObject({ outcome: "scope_change", pendingApplication: false });
      expect(current.scopeChange).toMatchObject({ status: "rejected" });
      const [decided] = await issueEvents(t, f, "scope_change.decided", issue.id);
      expect(decided!.payload).toMatchObject({ status: "rejected", hasNote: true });
      expect(JSON.stringify(decided!.payload)).not.toContain("exigência");
      const transitions = await issueEvents(t, f, "issue.transitioned", issue.id);
      expect(transitions.at(-1)).toMatchObject({
        fromState: "needs_info",
        toState: returnState,
        actorType: "user",
        actorId: po.id,
        payload: { trigger: "scope_decision", scopeChangeId: change.id, decision: "rejected" },
      });
      // A spec não ganhou versão: o dev segue do checkpoint com a mesma spec.
      expect(await issueEvents(t, f, "spec.version_created", issue.id)).toHaveLength(1);
    },
  );

  it("recusada com a DoR falhando: a decisão vale e a tarefa fica em needs_info (P8)", async () => {
    const f = await healthyTenant(t);
    const { issue, change } = await pendingChange(f, "implementation");
    await setDor(t, f, issue.id, "missing_fields");
    const body = await ok(decideScopeChange(t, change.id, token(f, "po"), "rejected"));
    expect(body.status).toBe("rejected");
    expect(await stateOf(f, issue.id)).toBe("needs_info");
    expect(t.workflowQueue.syncFor(issue.id)).toEqual([]);
  });

  it("com a DoR falhando, a decisão vale e a tarefa fica em needs_info (P8)", async () => {
    const f = await healthyTenant(t);
    const { issue, feedback, change } = await pendingChange(f);
    await setDor(t, f, issue.id, "missing_fields");
    const body = await ok(decideScopeChange(t, change.id, token(f, "po"), "approved"));
    expect(body.status).toBe("approved");
    expect(await stateOf(f, issue.id)).toBe("needs_info");
    expect(t.workflowQueue.syncFor(issue.id)).toEqual([]);
    const transitions = await issueEvents(t, f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)!.toState).toBe("needs_info");
    expect(await issueEvents(t, f, "scope_change.decided", issue.id)).toHaveLength(1);
    // Só fica pendente de aplicação quando a tarefa chegar a ready (a entrada da 010 faz isso).
    expect((await feedbackOf(f, issue.externalKey, feedback.id)).pendingApplication).toBe(false);
  });

  it("Tech Lead: 403 no padrão (Só o PO); decide quando o tenant permite", async () => {
    const f = await healthyTenant(t);
    const { issue, change } = await pendingChange(f);
    const lead = f.tenant.users.lead!;
    const denied = await decideScopeChange(t, change.id, lead.token, "approved");
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("FORBIDDEN");
    expect(await stateOf(f, issue.id)).toBe("needs_info");
    await allowTechLead(f, "po_or_tech_lead");
    const body = await ok(decideScopeChange(t, change.id, lead.token, "approved"));
    expect(body.decidedBy).toMatchObject({ id: lead.id });
    expect(await stateOf(f, issue.id)).toBe("ready");
  });

  it("já decidida ou resolvida no tracker: 409", async () => {
    const f = await healthyTenant(t);
    const decided = await pendingChange(f);
    await ok(decideScopeChange(t, decided.change.id, token(f, "po"), "approved"));
    const again = await decideScopeChange(t, decided.change.id, token(f, "po"), "rejected");
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({
      code: "CONFLICT",
      message: FEEDBACK_MESSAGES.scopeChangeAlreadyDecided,
    });
    const resolved = await pendingChange(f);
    await t.db.withTenant(f.tenant.id, (tx) =>
      scopeChangesRepo.resolvePendingInTracker(tx, resolved.issue.id),
    );
    const late = await decideScopeChange(t, resolved.change.id, token(f, "po"), "approved");
    expect(late.status).toBe(409);
    expect(late.body.message).toBe(FEEDBACK_MESSAGES.scopeChangeAlreadyDecided);
  });

  it("sem a permissão: 403; fora do projeto ou inexistente: 404; decisão inválida: 400; sem token: 401", async () => {
    const f = await healthyTenant(t);
    const { issue, change } = await pendingChange(f);
    for (const user of ["dev", "admin", "auditor"]) {
      const res = await decideScopeChange(t, change.id, token(f, user), "approved");
      expect(res.status, user).toBe(403);
    }
    await allowTechLead(f, "po_or_tech_lead");
    expect((await decideScopeChange(t, change.id, token(f, "leadCrm"), "approved")).status).toBe(
      404,
    );
    expect((await decideScopeChange(t, uuidv7(), token(f, "po"), "approved")).status).toBe(404);
    const path = `/scope-changes/${change.id}/decision`;
    const invalid = await call(t.baseUrl, "POST", path, {
      token: token(f, "po"),
      body: { decision: "denied" },
    });
    expect(invalid.status).toBe(400);
    expect((await call(t.baseUrl, "POST", path, { body: { decision: "approved" } })).status).toBe(
      401,
    );
    expect(await issueEvents(t, f, "scope_change.decided", issue.id)).toEqual([]);
    expect(await stateOf(f, issue.id)).toBe("needs_info");
  });
});
