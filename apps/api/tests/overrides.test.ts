// Feature 012 (RF-019): pedido de override de um feedback recusado e a decisão de quem tem
// `overrides.approve`. A decisão libera o feedback; quem escreve a versão é o Claude Code do dev (ADR-0015).
import { FEEDBACK_MESSAGES, overrideListSchema, overrideSchema } from "@issue-pilot/contracts";
import { scopeChangesRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, createTestApp, findIssue, seedDocumentVersion, type TestApp } from "./helpers.js";
import {
  decideOverride,
  healthyTenant,
  issueEvents,
  listFeedback,
  moveThrough,
  ok,
  rejected,
  requestOverride,
  resetFeedbackQueue,
  reviewed,
  ruleFinding,
  SCOPE,
  send,
  verdict,
  type SpecFixture,
} from "./feedback-helpers.js";
import { createRule } from "./spec-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetFeedbackQueue(t));

const JUSTIFICATION = "exigência do cliente, aprovada pelo jurídico";
const token = (f: SpecFixture, user: string) => f.tenant.users[user]!.token;
const stateOf = async (f: SpecFixture, issueId: string) =>
  (await findIssue(t.db, f.tenant.id, issueId))!.state;
const feedbackOf = async (f: SpecFixture, key: string, id: string) =>
  (await ok(listFeedback(t, f, key))).data.find((item) => item.id === id)!;

/** Feedback recusado por duas coisas: a regra blocker do tenant e um documento da base. */
async function rejectedByTwo(f: SpecFixture, key: string) {
  const doc = await seedDocumentVersion(t.db, f.tenant, { title: "politica-lgpd.pdf" });
  t.workflowQueue.conflictResult = verdict({
    conflicts: [ruleFinding(f)],
    documentConflicts: [
      {
        documentId: doc.documentId,
        documentVersionId: doc.versionId,
        title: "politica-lgpd.pdf",
        version: 1,
        explanation: "O documento proíbe enviar CPF a terceiros.",
      },
    ],
  });
  const feedback = await ok(send(t, f, key, "logar e enviar o CPF"), 201);
  t.workflowQueue.conflictResult = verdict();
  return { feedback, doc };
}

/** Tarefa em spec_review com um feedback recusado e o pedido de override feito pelo dev. */
async function pendingOverride(f: SpecFixture) {
  const issue = await reviewed(t, f);
  const feedback = await rejected(t, f, issue.externalKey);
  const { data } = await ok(requestOverride(t, f, feedback.id), 201);
  t.workflowQueue.commentJobs.length = 0;
  return { issue, feedback, override: data[0]! };
}

describe("POST /feedback/{feedbackId}/overrides", () => {
  it("cria um pedido por conflito bloqueante, com a mesma justificativa, um comentário e um evento cada", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const { feedback, doc } = await rejectedByTwo(f, issue.externalKey);
    const dev = f.tenant.users.dev!;
    const res = await requestOverride(t, f, feedback.id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { data } = overrideListSchema.parse(res.body);
    expect(data).toHaveLength(2);
    const [byRule, byDocument] = data;
    expect(byRule).toMatchObject({
      feedbackId: feedback.id,
      feedbackBody: "logar e enviar o CPF",
      issueKey: issue.externalKey,
      projectId: f.projectId,
      checkpoint: "plan",
      ruleVersionId: f.ruleVersionId,
      ruleTitle: f.ruleTitle,
      ruleVersion: 1,
      document: null,
      explanation: "O feedback pede para registrar o CPF nos logs.",
      justification: JUSTIFICATION,
      status: "requested",
      decidedBy: null,
      decidedAt: null,
      note: null,
    });
    expect(byRule!.requestedBy).toMatchObject({ id: dev.id, name: dev.name });
    expect(byDocument).toMatchObject({
      ruleVersionId: null,
      ruleTitle: null,
      ruleVersion: null,
      document: { documentVersionId: doc.versionId, title: "politica-lgpd.pdf", version: 1 },
      status: "requested",
    });
    expect(t.workflowQueue.commentJobs.map((job) => job.body)).toEqual([
      `Override pedido por ${dev.name} para a regra "${f.ruleTitle}" (v1). Aguardando aprovação de um Tech Lead ou Admin.`,
      `Override pedido por ${dev.name} para o documento "politica-lgpd.pdf · versão 1". Aguardando aprovação de um Tech Lead ou Admin.`,
    ]);
    const events = await issueEvents(t, f, "override.requested", issue.id);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ actorType: "user", actorId: dev.id });
    expect(events[0]!.payload).toEqual({
      overrideId: byRule!.id,
      feedbackId: feedback.id,
      ruleVersionId: f.ruleVersionId,
      documentVersionId: null,
      justification: JUSTIFICATION,
      requestedBy: dev.id,
    });
    expect(events[1]!.payload).toMatchObject({
      documentVersionId: doc.versionId,
      ruleVersionId: null,
    });
    const requested = await issueEvents(t, f, "issue.comment_requested", issue.id);
    expect(requested.map((event) => (event.payload as { reason: string }).reason)).toEqual([
      "override",
      "override",
    ]);
    // O feedback continua recusado, agora com os pedidos.
    const current = await feedbackOf(f, issue.externalKey, feedback.id);
    expect(current).toMatchObject({ outcome: "rejected_conflict", pendingApplication: false });
    expect(current.overrides.map((item) => item.status)).toEqual(["requested", "requested"]);
  });

  it("regra warning não entra no pedido; feedback recusado só por warning não aceita override", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const rule = await createRule(t, f.tenant, "Evitar dependências novas sem ADR", "warning");
    const warning = ruleFinding(
      f,
      "warning",
      rule.currentVersionId,
      "Evitar dependências novas sem ADR",
    );
    t.workflowQueue.conflictResult = verdict({ conflicts: [warning] });
    const onlyWarning = await ok(send(t, f, issue.externalKey, "adicionar a lib X"), 201);
    const refused = await requestOverride(t, f, onlyWarning.id);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: "CONFLICT",
      message: FEEDBACK_MESSAGES.warningNeedsJustification,
    });
    t.workflowQueue.conflictResult = verdict({ conflicts: [warning, ruleFinding(f)] });
    const both = await ok(send(t, f, issue.externalKey, "adicionar a lib X e logar o CPF"), 201);
    const { data } = await ok(requestOverride(t, f, both.id), 201);
    expect(data.map((item) => item.ruleVersionId)).toEqual([f.ruleVersionId]);
  });

  it("recusas: feedback aceito, pedido repetido, tarefa fora do checkpoint e justificativa curta", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const feedback = await rejected(t, f, issue.externalKey);
    const short = await requestOverride(t, f, feedback.id, { justification: "porque sim" });
    expect(short.status).toBe(201);
    const tooShort = await requestOverride(t, f, feedback.id, { justification: "curta" });
    expect(tooShort.status).toBe(400);
    const again = await requestOverride(t, f, feedback.id);
    expect(again.status).toBe(409);
    expect(again.body.message).toBe(FEEDBACK_MESSAGES.overrideAlreadyRequested);

    const second = await rejected(t, f, issue.externalKey);
    await moveThrough(t, f, (await findIssue(t.db, f.tenant.id, issue.id))!, ["spec_approved"]);
    const late = await requestOverride(t, f, second.id);
    expect(late.status).toBe(409);
    expect(late.body.message).toBe(FEEDBACK_MESSAGES.notInCheckpoint);

    const other = await reviewed(t, f);
    const accepted = await ok(send(t, f, other.externalKey, "usar fila"), 201);
    const notRejected = await requestOverride(t, f, accepted.id);
    expect(notRejected.status).toBe(409);
    expect(notRejected.body.message).toBe(FEEDBACK_MESSAGES.notOverridable);
  });

  it("só o autor pede: outro dev e quem não enxerga o projeto recebem 404; sem pipeline.execute, 403", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const feedback = await rejected(t, f, issue.externalKey);
    for (const user of ["dev2", "lead", "devCrm"]) {
      const res = await requestOverride(t, f, feedback.id, { token: token(f, user) });
      expect(res.status, user).toBe(404);
    }
    for (const user of ["po", "admin", "auditor"]) {
      const res = await requestOverride(t, f, feedback.id, { token: token(f, user) });
      expect(res.status, user).toBe(403);
    }
    expect((await requestOverride(t, f, uuidv7())).status).toBe(404);
    expect(
      (
        await call(t.baseUrl, "POST", `/feedback/${feedback.id}/overrides`, {
          body: { justification: JUSTIFICATION },
        })
      ).status,
    ).toBe(401);
    expect(await issueEvents(t, f, "override.requested", issue.id)).toEqual([]);
  });

  it("fila do comentário fora: 503 e nenhum pedido gravado", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const feedback = await rejected(t, f, issue.externalKey);
    t.workflowQueue.failComments = true;
    expect((await requestOverride(t, f, feedback.id)).status).toBe(503);
    expect((await feedbackOf(f, issue.externalKey, feedback.id)).overrides).toEqual([]);
    t.workflowQueue.failComments = false;
    expect((await requestOverride(t, f, feedback.id)).status).toBe(201);
  });
});

describe("GET /overrides", () => {
  const list = (userToken: string, query = "") =>
    call<{ data: Array<{ id: string; status: string }>; code?: string }>(
      t.baseUrl,
      "GET",
      `/overrides${query}`,
      { token: userToken },
    );

  it("lista para quem tem overrides.approve, só dos projetos em que tem a permissão", async () => {
    const f = await healthyTenant(t);
    const first = await pendingOverride(f);
    const second = await pendingOverride(f);
    await ok(decideOverride(t, second.override.id, token(f, "lead"), "denied", "não"));
    for (const user of ["admin", "lead"]) {
      const res = await list(token(f, user));
      expect(res.status, user).toBe(200);
      const { data } = overrideListSchema.parse(res.body);
      expect(data.map((item) => item.id)).toEqual([first.override.id, second.override.id]);
    }
    const requested = await ok(list(token(f, "lead"), "?status=requested"));
    expect(requested.data.map((item) => item.id)).toEqual([first.override.id]);
    const denied = await ok(list(token(f, "lead"), "?status=denied"));
    expect(denied.data.map((item) => item.id)).toEqual([second.override.id]);
    // Tech Lead de outro projeto tem a permissão, mas não vê os pedidos deste.
    expect((await ok(list(token(f, "leadCrm")))).data).toEqual([]);
    for (const user of ["dev", "po", "auditor"]) {
      const res = await list(token(f, user));
      expect(res.status, user).toBe(403);
      expect(res.body.code).toBe("FORBIDDEN");
    }
    expect((await list(token(f, "lead"), "?status=pending")).status).toBe(400);
    expect((await call(t.baseUrl, "GET", "/overrides")).status).toBe(401);
  });
});

describe("POST /overrides/{overrideId}/decision", () => {
  it("aprovar libera o feedback, grava a auditoria e comenta; a tarefa e a spec não mudam", async () => {
    const f = await healthyTenant(t);
    const { issue, feedback, override } = await pendingOverride(f);
    t.workflowQueue.syncJobs.length = 0;
    const lead = f.tenant.users.lead!;
    const dev = f.tenant.users.dev!;
    const res = await decideOverride(t, override.id, lead.token, "approved");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = overrideSchema.parse(res.body);
    expect(body).toMatchObject({ id: override.id, status: "approved", note: null });
    expect(body.decidedBy).toMatchObject({ id: lead.id, name: lead.name });
    expect(body.decidedAt).not.toBeNull();

    const current = await feedbackOf(f, issue.externalKey, feedback.id);
    expect(current).toMatchObject({
      outcome: "overridden",
      pendingApplication: true,
      resultingSpecVersion: null,
    });
    // A decisão não escreve spec nem move a tarefa (ADR-0015).
    expect(await stateOf(f, issue.id)).toBe("spec_review");
    expect(t.workflowQueue.syncFor(issue.id)).toEqual([]);
    const spec = await ok(
      call(t.baseUrl, "GET", `/issues/${issue.externalKey}/spec`, { token: f.dev }),
    );
    expect(spec.currentVersion).toBe(1);

    const [decided] = await issueEvents(t, f, "override.decided", issue.id);
    expect(decided).toMatchObject({ actorType: "user", actorId: lead.id });
    expect(decided!.payload).toEqual({
      overrideId: override.id,
      feedbackId: feedback.id,
      ruleVersionId: f.ruleVersionId,
      documentVersionId: null,
      justification: JUSTIFICATION,
      requestedBy: dev.id,
      decision: "approved",
      decidedBy: lead.id,
      hasNote: false,
    });
    expect(t.workflowQueue.commentJobs.map((job) => job.body)).toEqual([
      `Override aprovado por ${lead.name} para a regra "${f.ruleTitle}" (v1). Justificativa: ${JUSTIFICATION}`,
    ]);
  });

  it("o Tenant Admin também decide; negar grava a nota, mantém a recusa e comenta", async () => {
    const f = await healthyTenant(t);
    const { issue, feedback, override } = await pendingOverride(f);
    const admin = f.tenant.users.admin!;
    const body = await ok(
      decideOverride(t, override.id, admin.token, "denied", " use mascaramento "),
    );
    expect(body).toMatchObject({ status: "denied", note: "use mascaramento" });
    expect(body.decidedBy).toMatchObject({ id: admin.id });
    const current = await feedbackOf(f, issue.externalKey, feedback.id);
    expect(current).toMatchObject({ outcome: "rejected_conflict", pendingApplication: false });
    const [decided] = await issueEvents(t, f, "override.decided", issue.id);
    expect(decided!.payload).toMatchObject({ decision: "denied", hasNote: true });
    // A nota não vai para o evento nem para o comentário.
    expect(JSON.stringify(decided!.payload)).not.toContain("mascaramento");
    expect(t.workflowQueue.commentJobs.map((job) => job.body)).toEqual([
      `Override negado por ${admin.name} para a regra "${f.ruleTitle}" (v1).`,
    ]);
  });

  it("dois conflitos: o feedback só é liberado com os dois aprovados", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const { feedback } = await rejectedByTwo(f, issue.externalKey);
    const { data } = await ok(requestOverride(t, f, feedback.id), 201);
    await ok(decideOverride(t, data[0]!.id, token(f, "lead"), "approved"));
    expect(await feedbackOf(f, issue.externalKey, feedback.id)).toMatchObject({
      outcome: "rejected_conflict",
      pendingApplication: false,
    });
    await ok(decideOverride(t, data[1]!.id, token(f, "admin"), "approved"));
    expect(await feedbackOf(f, issue.externalKey, feedback.id)).toMatchObject({
      outcome: "overridden",
      pendingApplication: true,
    });
  });

  it("negar um fecha os outros pedidos pendentes do mesmo feedback como negados", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const { feedback } = await rejectedByTwo(f, issue.externalKey);
    const { data } = await ok(requestOverride(t, f, feedback.id), 201);
    await ok(decideOverride(t, data[0]!.id, token(f, "lead"), "denied", "não"));
    const current = await feedbackOf(f, issue.externalKey, feedback.id);
    expect(current.outcome).toBe("rejected_conflict");
    expect(current.overrides.map((item) => item.status)).toEqual(["denied", "denied"]);
    expect(current.overrides[1]).toMatchObject({ decidedBy: null, note: null });
    const events = await issueEvents(t, f, "override.decided", issue.id);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ actorType: "system" });
    expect(events[1]!.payload).toMatchObject({
      overrideId: data[1]!.id,
      decision: "denied",
      reason: "sibling_denied",
      decidedBy: null,
    });
    // O pedido fechado não pode mais ser decidido.
    const late = await decideOverride(t, data[1]!.id, token(f, "lead"), "approved");
    expect(late.status).toBe(409);
    expect(late.body.message).toBe(FEEDBACK_MESSAGES.overrideAlreadyDecided);
  });

  it("quem pediu não decide (nem aprova nem nega): 409", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const lead = f.tenant.users.lead!;
    t.workflowQueue.conflictResult = verdict({ conflicts: [ruleFinding(f)] });
    const feedback = await ok(
      send(t, f, issue.externalKey, "logar o CPF", { token: lead.token }),
      201,
    );
    const { data } = await ok(requestOverride(t, f, feedback.id, { token: lead.token }), 201);
    for (const decision of ["approved", "denied"] as const) {
      const res = await decideOverride(t, data[0]!.id, lead.token, decision);
      expect(res.status, decision).toBe(409);
      expect(res.body).toMatchObject({
        code: "CONFLICT",
        message: FEEDBACK_MESSAGES.requesterCannotDecide,
      });
    }
    expect((await ok(decideOverride(t, data[0]!.id, token(f, "admin"), "approved"))).status).toBe(
      "approved",
    );
  });

  it("tarefa fora do checkpoint: aprovar responde 409, negar continua possível (P9)", async () => {
    const f = await healthyTenant(t);
    const { issue, override } = await pendingOverride(f);
    await moveThrough(t, f, (await findIssue(t.db, f.tenant.id, issue.id))!, ["spec_approved"]);
    const res = await decideOverride(t, override.id, token(f, "lead"), "approved");
    expect(res.status).toBe(409);
    expect(res.body.message).toBe(FEEDBACK_MESSAGES.notInCheckpoint);
    expect((await ok(decideOverride(t, override.id, token(f, "lead"), "denied"))).status).toBe(
      "denied",
    );
  });

  it("já decidido: 409; sem a permissão: 403; fora do projeto ou inexistente: 404; decisão inválida: 400", async () => {
    const f = await healthyTenant(t);
    const { issue, override } = await pendingOverride(f);
    for (const user of ["dev", "dev2", "po", "auditor"]) {
      const res = await decideOverride(t, override.id, token(f, user), "approved");
      expect(res.status, user).toBe(403);
      expect(res.body.code).toBe("FORBIDDEN");
    }
    expect((await decideOverride(t, override.id, token(f, "leadCrm"), "approved")).status).toBe(
      404,
    );
    expect((await decideOverride(t, uuidv7(), token(f, "lead"), "approved")).status).toBe(404);
    const invalid = await call(t.baseUrl, "POST", `/overrides/${override.id}/decision`, {
      token: token(f, "lead"),
      body: { decision: "rejected" },
    });
    expect(invalid.status).toBe(400);
    expect(await issueEvents(t, f, "override.decided", issue.id)).toEqual([]);
    await ok(decideOverride(t, override.id, token(f, "lead"), "approved"));
    const again = await decideOverride(t, override.id, token(f, "admin"), "denied");
    expect(again.status).toBe(409);
    expect(again.body.message).toBe(FEEDBACK_MESSAGES.overrideAlreadyDecided);
  });

  it("fila do comentário fora: 503 e o pedido continua pendente", async () => {
    const f = await healthyTenant(t);
    const { issue, feedback, override } = await pendingOverride(f);
    t.workflowQueue.failComments = true;
    expect((await decideOverride(t, override.id, token(f, "lead"), "approved")).status).toBe(503);
    const current = await feedbackOf(f, issue.externalKey, feedback.id);
    expect(current.outcome).toBe("rejected_conflict");
    expect(current.overrides[0]!.status).toBe("requested");
  });

  it("feedback que também muda o escopo: aprovado o override, a tarefa vai ao PO", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    t.workflowQueue.conflictResult = verdict({ conflicts: [ruleFinding(f)], scopeChange: SCOPE });
    const text = "logar o CPF e tirar o e-mail";
    const feedback = await ok(send(t, f, issue.externalKey, text), 201);
    const { data } = await ok(requestOverride(t, f, feedback.id), 201);
    t.workflowQueue.commentJobs.length = 0;
    t.workflowQueue.syncJobs.length = 0;
    await ok(decideOverride(t, data[0]!.id, token(f, "lead"), "approved"));
    const current = await feedbackOf(f, issue.externalKey, feedback.id);
    // O override libera a regra, não a decisão do PO.
    expect(current).toMatchObject({ outcome: "overridden", pendingApplication: false });
    expect(current.scopeChange).toMatchObject({
      status: "pending",
      affectedAcceptanceCriteria: ["AC-2"],
      checkpoint: "plan",
    });
    expect(await stateOf(f, issue.id)).toBe("needs_info");
    const pending = await t.db.withTenant(f.tenant.id, (tx) =>
      scopeChangesRepo.findPendingByIssue(tx, issue.id),
    );
    expect(pending!.returnState).toBe("spec_review");
    expect(t.workflowQueue.commentJobs).toHaveLength(2);
    expect(t.workflowQueue.commentJobs[1]!.body).toContain(
      `O feedback "${text}" muda o escopo (AC-2):`,
    );
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
    const transitions = await issueEvents(t, f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)).toMatchObject({
      toState: "needs_info",
      actorType: "system",
      payload: { trigger: "scope_change", feedbackId: feedback.id },
    });
  });
});
