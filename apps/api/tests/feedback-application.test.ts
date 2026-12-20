// Feature 012 (ADR-0015): a versão que aplica um feedback liberado é salva pelo `save_spec` com o
// `feedbackId`; o contexto traz os feedbacks a aplicar (`pendingFeedback`); o detalhe e o status da tarefa
// mostram o histórico e os avisos.
import {
  FEEDBACK_MESSAGES,
  ISSUE_INTAKE_MESSAGES,
  issueContextSchema,
  issueDetailSchema,
  issueStatusSchema,
  type Spec,
} from "@issue-pilot/contracts";
import { SECRET_PLACEHOLDER } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, createTestApp, findIssue, type TestApp } from "./helpers.js";
import {
  decideOverride,
  decideScopeChange,
  healthyTenant,
  implReview,
  issueEvents,
  listFeedback,
  ok,
  rejected,
  requestOverride,
  resetFeedbackQueue,
  reviewed,
  ruleFinding,
  scopeChanged,
  send,
  setDor,
  verdict,
  type SpecFixture,
} from "./feedback-helpers.js";
import { contentMd, regenerate, save, task, versionBody } from "./spec-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetFeedbackQueue(t));

const token = (f: SpecFixture, user: string) => f.tenant.users[user]!.token;
const issueOf = async (f: SpecFixture, issueId: string) =>
  (await findIssue(t.db, f.tenant.id, issueId))!;
const feedbackOf = async (f: SpecFixture, key: string, id: string) =>
  (await ok(listFeedback(t, f, key))).data.find((item) => item.id === id)!;
const specOf = (f: SpecFixture, key: string) =>
  ok(call<Spec>(t.baseUrl, "GET", `/issues/${key}/spec`, { token: f.dev }));

/** Delta sobre a v1: a T-2 invalidada e a T-3 nova, com o `feedbackId` quando houver. */
const delta = (f: SpecFixture, feedbackId?: string, extra = "v2") =>
  versionBody(f, {
    baseVersion: 1,
    contentMd: contentMd(extra),
    planTasks: [{ code: "T-2", action: "invalidate" }, task("T-3", ["AC-2"])],
    ...(feedbackId ? { feedbackId } : {}),
  });

/** Feedback recusado pela regra blocker, com o override pedido pelo dev e aprovado pelo Tech Lead. */
async function overridden(f: SpecFixture, key: string) {
  const feedback = await rejected(t, f, key);
  const { data } = await ok(requestOverride(t, f, feedback.id), 201);
  await ok(decideOverride(t, data[0]!.id, token(f, "lead"), "approved"));
  return feedback;
}

describe("save_spec com feedbackId", () => {
  it("checkpoint 1: salva a versão do feedback aceito e volta a spec_review", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const feedback = await ok(send(t, f, issue.externalKey, "usar fila em vez de cron"), 201);
    const res = await save(t, f, issue.externalKey, delta(f, feedback.id));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.currentVersion).toBe(2);
    expect(res.body.current.createdFromFeedbackId).toBe(feedback.id);
    expect((await issueOf(f, issue.id)).state).toBe("spec_review");
    expect(await feedbackOf(f, issue.externalKey, feedback.id)).toMatchObject({
      outcome: "accepted",
      resultingSpecVersion: 2,
      pendingApplication: false,
    });
    const events = await issueEvents(t, f, "spec.version_created", issue.id);
    expect(events.at(-1)!.payload).toMatchObject({
      feedbackId: feedback.id,
      overriddenRuleVersionIds: [],
      tasksAdded: 1,
      tasksInvalidated: 1,
    });
    // O mesmo feedback não gera outra versão.
    await regenerate(t, f, issue.externalKey);
    const again = await save(t, f, issue.externalKey, {
      ...delta(f, feedback.id, "v3"),
      baseVersion: 2,
      planTasks: [],
    });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({
      code: "CONFLICT",
      message: FEEDBACK_MESSAGES.notApplicable,
    });
  });

  it("checkpoint 2: salva com a tarefa em impl_review, que vai a implementing; a aprovação do plano não muda", async () => {
    const f = await healthyTenant(t);
    const issue = await implReview(t, f);
    const feedback = await ok(send(t, f, issue.externalKey, "trocar o cron por fila"), 201);
    expect((await issueOf(f, issue.id)).state).toBe("impl_review");
    t.workflowQueue.syncJobs.length = 0;
    const res = await save(t, f, issue.externalKey, delta(f, feedback.id));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ currentVersion: 2, approvedVersion: 1 });
    const row = await issueOf(f, issue.id);
    expect(row).toMatchObject({ state: "implementing", gateIteration: 0 });
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
    const transitions = await issueEvents(t, f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)).toMatchObject({
      fromState: "impl_review",
      toState: "implementing",
      actorType: "user",
      actorId: f.tenant.users.dev!.id,
      payload: { trigger: "feedback", feedbackId: feedback.id, specVersion: 2 },
    });
    expect(await feedbackOf(f, issue.externalKey, feedback.id)).toMatchObject({
      resultingSpecVersion: 2,
      pendingApplication: false,
    });
    // O que a próxima execução faz: a tarefa nova e a invalidada.
    expect(res.body.planTasks.map((item) => [item.code, item.status])).toEqual([
      ["T-1", "pending"],
      ["T-2", "invalidated"],
      ["T-3", "pending"],
    ]);
  });

  it("em impl_review, sem feedback (ou com um do checkpoint 1) não salva; a rota genérica não faz a transição", async () => {
    const f = await healthyTenant(t);
    const issue = await implReview(t, f);
    const without = await save(t, f, issue.externalKey, delta(f));
    expect(without.status).toBe(409);
    expect(without.body.code).toBe("INVALID_TRANSITION");
    const generic = await call(t.baseUrl, "POST", `/issues/${issue.externalKey}/transitions`, {
      token: f.dev,
      body: {
        to: "implementing",
        repositoryId: f.repositoryId,
        branchName: `feat/${issue.externalKey}`,
      },
    });
    expect(generic.status).toBe(403);
    expect((await issueOf(f, issue.id)).state).toBe("impl_review");
    expect((await specOf(f, issue.externalKey)).currentVersion).toBe(1);
  });

  it("recusa feedback de outra tarefa, não liberado, inexistente, ou ainda sem a transição do comando", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const other = await reviewed(t, f);
    const foreign = await ok(send(t, f, other.externalKey, "usar fila"), 201);
    const refused = await rejected(t, f, issue.externalKey);
    await regenerate(t, f, issue.externalKey);
    for (const feedbackId of [foreign.id, refused.id, uuidv7()]) {
      const res = await save(t, f, issue.externalKey, delta(f, feedbackId));
      expect(res.status, feedbackId).toBe(409);
      expect(res.body).toMatchObject({
        code: "CONFLICT",
        message: FEEDBACK_MESSAGES.notApplicable,
      });
    }
    expect((await specOf(f, issue.externalKey)).currentVersion).toBe(1);
    // Nenhuma chamada de IA para o que é recusado antes do veredito.
    expect(t.workflowQueue.conflictChecks.filter((job) => job.subject === "spec")).toHaveLength(2);

    // Override aprovado com a tarefa ainda em spec_review: falta o comando levar a spec_generating.
    const waiting = await reviewed(t, f);
    const released = await overridden(f, waiting.externalKey);
    const early = await save(t, f, waiting.externalKey, delta(f, released.id));
    expect(early.status).toBe(409);
    expect(early.body.code).toBe("INVALID_TRANSITION");
  });

  it("override aprovado: a versão que fere a regra liberada é aceita, e o evento registra o desconto (P5)", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const feedback = await overridden(f, issue.externalKey);
    await regenerate(t, f, issue.externalKey);
    // A spec que aplica o feedback fere a mesma regra blocker.
    t.workflowQueue.conflictResult = (job) =>
      job.subject === "spec" ? { status: "ok", conflicts: [ruleFinding(f)] } : verdict();
    const blocked = await save(t, f, issue.externalKey, delta(f));
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe("RULE_CONFLICT");
    const res = await save(t, f, issue.externalKey, delta(f, feedback.id));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.current.createdFromFeedbackId).toBe(feedback.id);
    expect((await issueOf(f, issue.id)).state).toBe("spec_review");
    expect(await feedbackOf(f, issue.externalKey, feedback.id)).toMatchObject({
      outcome: "overridden",
      resultingSpecVersion: 2,
      pendingApplication: false,
    });
    const events = await issueEvents(t, f, "spec.version_created", issue.id);
    expect(events.at(-1)!.payload).toMatchObject({
      feedbackId: feedback.id,
      overriddenRuleVersionIds: [f.ruleVersionId],
    });
  });

  it("o desconto vale só para a versão exata da regra: outra regra, ou a mesma com versão nova, barra", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const feedback = await overridden(f, issue.externalKey);
    await regenerate(t, f, issue.externalKey);
    const newer = { ...ruleFinding(f), ruleVersionId: uuidv7(), ruleVersion: 2 };
    t.workflowQueue.conflictResult = (job) =>
      job.subject === "spec" ? { status: "ok", conflicts: [ruleFinding(f), newer] } : verdict();
    const res = await save(t, f, issue.externalKey, delta(f, feedback.id));
    expect(res.status).toBe(422);
    // O 422 traz só o que continua barrando.
    expect(res.body.conflicts!.map((conflict) => conflict.ruleVersionId)).toEqual([
      newer.ruleVersionId,
    ]);
    expect((await specOf(f, issue.externalKey)).currentVersion).toBe(1);
  });

  it("mudança de escopo aprovada: o próximo spec, a partir de ready, salva a versão do feedback", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const feedback = await scopeChanged(t, f, issue.externalKey);
    await setDor(t, f, issue.id, "passed");
    await ok(decideScopeChange(t, feedback.scopeChange!.id, token(f, "po"), "approved"));
    await regenerate(t, f, issue.externalKey);
    const res = await save(t, f, issue.externalKey, delta(f, feedback.id));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await issueOf(f, issue.id)).state).toBe("spec_review");
    expect(await feedbackOf(f, issue.externalKey, feedback.id)).toMatchObject({
      outcome: "scope_change",
      resultingSpecVersion: 2,
      pendingApplication: false,
    });
  });

  it("uma versão salva sem o feedback faz ele perder a vez", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const feedback = await ok(send(t, f, issue.externalKey, "usar fila"), 201);
    await ok(save(t, f, issue.externalKey, delta(f)), 201);
    expect((await feedbackOf(f, issue.externalKey, feedback.id)).pendingApplication).toBe(false);
    await regenerate(t, f, issue.externalKey);
    const late = await save(t, f, issue.externalKey, {
      ...delta(f, feedback.id, "v3"),
      baseVersion: 2,
      planTasks: [],
    });
    expect(late.status).toBe(409);
    expect(late.body.message).toBe(FEEDBACK_MESSAGES.notApplicable);
  });
});

describe("override de um feedback que perdeu a vez", () => {
  /** Feedback recusado e, depois dele, a v2 salva a partir de outro feedback (a tarefa volta a spec_review). */
  async function superseded(f: SpecFixture, withRequest: boolean) {
    const issue = await reviewed(t, f);
    const refused = await rejected(t, f, issue.externalKey);
    const requested = withRequest ? await ok(requestOverride(t, f, refused.id), 201) : null;
    const accepted = await ok(send(t, f, issue.externalKey, "usar fila"), 201);
    await ok(save(t, f, issue.externalKey, delta(f, accepted.id)), 201);
    expect((await issueOf(f, issue.id)).state).toBe("spec_review");
    t.workflowQueue.commentJobs.length = 0;
    return { issue, refused, override: requested?.data[0] ?? null };
  }

  it("pedir: 409, sem pedido, comentário nem evento", async () => {
    const f = await healthyTenant(t);
    const { issue, refused } = await superseded(f, false);
    const res = await requestOverride(t, f, refused.id);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.message).toBe(FEEDBACK_MESSAGES.overrideSuperseded);
    expect((await feedbackOf(f, issue.externalKey, refused.id)).overrides).toEqual([]);
    expect(t.workflowQueue.commentJobs).toEqual([]);
    expect(await issueEvents(t, f, "override.requested", issue.id)).toEqual([]);
  });

  it("aprovar o pedido feito antes da versão nova: 409 e o feedback continua recusado; negar continua possível", async () => {
    const f = await healthyTenant(t);
    const { issue, refused, override } = await superseded(f, true);
    const res = await decideOverride(t, override!.id, token(f, "lead"), "approved");
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.message).toBe(FEEDBACK_MESSAGES.overrideSuperseded);
    expect(t.workflowQueue.commentJobs).toEqual([]);
    expect(await feedbackOf(f, issue.externalKey, refused.id)).toMatchObject({
      outcome: "rejected_conflict",
      pendingApplication: false,
      overrides: [{ status: "requested" }],
    });
    expect((await ok(decideOverride(t, override!.id, token(f, "lead"), "denied"))).status).toBe(
      "denied",
    );
  });
});

describe("feedback novo com outro pendente de aplicação (P10)", () => {
  const refusal = (key: string) => ({
    code: "CONFLICT",
    message: FEEDBACK_MESSAGES.pendingApplication(key),
  });

  it("checkpoint 2: o segundo feedback recebe 409 antes do julgamento, sem gravar nem comentar", async () => {
    const f = await healthyTenant(t);
    const issue = await implReview(t, f);
    const first = await ok(send(t, f, issue.externalKey, "usar fila"), 201);
    expect(first.pendingApplication).toBe(true);
    const checks = t.workflowQueue.conflictChecks.length;
    t.workflowQueue.commentJobs.length = 0;

    const res = await send(t, f, issue.externalKey, "usar cache");
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body).toMatchObject(refusal(issue.externalKey));
    expect(t.workflowQueue.conflictChecks).toHaveLength(checks);
    expect(t.workflowQueue.commentJobs).toEqual([]);
    expect((await ok(listFeedback(t, f, issue.externalKey))).data).toHaveLength(1);

    await ok(save(t, f, issue.externalKey, delta(f, first.id)), 201);
    expect((await issueOf(f, issue.id)).state).toBe("implementing");
    expect((await feedbackOf(f, issue.externalKey, first.id)).pendingApplication).toBe(false);
  });

  it("checkpoint 1: com um override aprovado e ainda não aplicado, o feedback novo recebe 409", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const released = await overridden(f, issue.externalKey);

    const res = await send(t, f, issue.externalKey, "usar fila");
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body).toMatchObject(refusal(issue.externalKey));

    await regenerate(t, f, issue.externalKey);
    await ok(save(t, f, issue.externalKey, delta(f, released.id)), 201);
    const next = await ok(send(t, f, issue.externalKey, "usar fila"), 201);
    expect(next.outcome).toBe("accepted");
  });

  it("um feedback recusado não trava o envio seguinte", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    await rejected(t, f, issue.externalKey);
    expect((await ok(send(t, f, issue.externalKey, "usar fila"), 201)).outcome).toBe("accepted");
  });
});

describe("GET /issues/{issueKey}/context — pendingFeedback", () => {
  const context = (f: SpecFixture, key: string) =>
    call(t.baseUrl, "GET", `/issues/${key}/context?repositoryId=${f.repositoryId}`, {
      token: f.dev,
    });

  it("traz o feedback aceito e ainda sem versão, sem segredos; some depois de aplicado", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    expect(
      issueContextSchema.parse((await context(f, issue.externalKey)).body).pendingFeedback,
    ).toEqual([]);
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const feedback = await ok(
      send(t, f, issue.externalKey, `usar fila com o token ${secret}`),
      201,
    );
    const res = await context(f, issue.externalKey);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = issueContextSchema.parse(res.body);
    expect(body.pendingFeedback).toEqual([
      {
        id: feedback.id,
        checkpoint: "plan",
        source: "developer",
        reviewerLogin: null,
        body: `usar fila com o token ${SECRET_PLACEHOLDER}`,
        origin: "accepted",
        warningJustification: null,
        overriddenRules: [],
        createdAt: feedback.createdAt,
      },
    ]);
    await ok(save(t, f, issue.externalKey, delta(f, feedback.id)), 201);
    expect(
      issueContextSchema.parse((await context(f, issue.externalKey)).body).pendingFeedback,
    ).toEqual([]);
  });

  it("override aprovado: vem com as regras liberadas; recusado e não decidido não vêm", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const refused = await rejected(t, f, issue.externalKey);
    await ok(requestOverride(t, f, refused.id), 201);
    expect(
      issueContextSchema.parse((await context(f, issue.externalKey)).body).pendingFeedback,
    ).toEqual([]);
    const other = await reviewed(t, f);
    const feedback = await overridden(f, other.externalKey);
    const body = issueContextSchema.parse((await context(f, other.externalKey)).body);
    expect(body.pendingFeedback).toMatchObject([
      {
        id: feedback.id,
        origin: "overridden",
        overriddenRules: [
          { ruleVersionId: f.ruleVersionId, ruleTitle: f.ruleTitle, ruleVersion: 1 },
        ],
      },
    ]);
  });

  it("mudança de escopo: só depois de aprovada e com a tarefa de volta a ready", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const feedback = await scopeChanged(t, f, issue.externalKey);
    await setDor(t, f, issue.id, "passed");
    expect(
      issueContextSchema.parse((await context(f, issue.externalKey)).body).pendingFeedback,
    ).toEqual([]);
    await ok(decideScopeChange(t, feedback.scopeChange!.id, token(f, "po"), "approved"));
    const body = issueContextSchema.parse((await context(f, issue.externalKey)).body);
    expect(body.pendingFeedback).toMatchObject([
      { id: feedback.id, origin: "scope_change_approved", checkpoint: "plan" },
    ]);
    // Recusada: nada a aplicar.
    const kept = await reviewed(t, f);
    const refused = await scopeChanged(t, f, kept.externalKey);
    await setDor(t, f, kept.id, "passed");
    await ok(decideScopeChange(t, refused.scopeChange!.id, token(f, "po"), "rejected"));
    expect(
      issueContextSchema.parse((await context(f, kept.externalKey)).body).pendingFeedback,
    ).toEqual([]);
  });
});

describe("detalhe e status da tarefa", () => {
  const detail = (f: SpecFixture, key: string) =>
    call(t.baseUrl, "GET", `/issues/${key}`, { token: f.dev });
  const notices = async (f: SpecFixture, key: string, user = "dev") => {
    const res = await call(t.baseUrl, "GET", `/issues/${key}/status`, { token: token(f, user) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // Só os avisos do feedback: a sincronização com o Jira fica pendente depois de cada transição.
    return issueStatusSchema
      .parse(res.body)
      .notices.filter((notice) => notice !== ISSUE_INTAKE_MESSAGES.syncPending);
  };

  it("GET /issues/{key} traz o histórico de feedback, do mais novo para o mais antigo", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    expect(issueDetailSchema.parse((await detail(f, issue.externalKey)).body).feedback).toEqual([]);
    const first = await rejected(t, f, issue.externalKey);
    const second = await ok(send(t, f, issue.externalKey, "usar fila"), 201);
    const body = issueDetailSchema.parse((await detail(f, issue.externalKey)).body);
    expect(body.feedback.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(body.feedback[1]!.conflicts[0]).toMatchObject({
      ruleTitle: f.ruleTitle,
      ruleVersion: 1,
    });
  });

  it("override: aguardando, aprovado (com o comando para aplicar) e negado (com a nota)", async () => {
    const f = await healthyTenant(t);
    const lead = f.tenant.users.lead!;
    const issue = await reviewed(t, f);
    const feedback = await rejected(t, f, issue.externalKey);
    expect(await notices(f, issue.externalKey)).toEqual([]);
    const { data } = await ok(requestOverride(t, f, feedback.id), 201);
    expect(await notices(f, issue.externalKey)).toEqual([FEEDBACK_MESSAGES.statusOverridePending]);
    await ok(decideOverride(t, data[0]!.id, lead.token, "approved"));
    expect(await notices(f, issue.externalKey)).toEqual([
      FEEDBACK_MESSAGES.statusOverrideApproved(lead.name, issue.externalKey),
    ]);
    // Aplicado, o aviso some.
    await regenerate(t, f, issue.externalKey);
    await ok(save(t, f, issue.externalKey, delta(f, feedback.id)), 201);
    expect(await notices(f, issue.externalKey)).not.toContain(
      FEEDBACK_MESSAGES.statusOverrideApproved(lead.name, issue.externalKey),
    );

    const other = await reviewed(t, f);
    const refused = await rejected(t, f, other.externalKey);
    const requested = await ok(requestOverride(t, f, refused.id), 201);
    await ok(decideOverride(t, requested.data[0]!.id, lead.token, "denied", "use mascaramento"));
    expect(await notices(f, other.externalKey)).toEqual([
      FEEDBACK_MESSAGES.overrideDenied(lead.name, "use mascaramento"),
    ]);
    // Um feedback mais novo tira o aviso do anterior.
    await ok(send(t, f, other.externalKey, "usar fila"), 201);
    expect(await notices(f, other.externalKey)).not.toContain(
      FEEDBACK_MESSAGES.overrideDenied(lead.name, "use mascaramento"),
    );
  });

  it("feedback aceito e ainda sem versão: o aviso manda aplicar; some depois da versão", async () => {
    const f = await healthyTenant(t);
    // Checkpoint 2: a tarefa fica em impl_review até o delta ser salvo.
    const issue = await implReview(t, f);
    const feedback = await ok(send(t, f, issue.externalKey, "usar fila"), 201);
    expect(await notices(f, issue.externalKey)).toEqual([
      FEEDBACK_MESSAGES.statusAcceptedPending(issue.externalKey),
    ]);
    await ok(save(t, f, issue.externalKey, delta(f, feedback.id)), 201);
    expect(await notices(f, issue.externalKey)).toEqual([]);
    // Checkpoint 1: a geração interrompida deixa a tarefa em spec_generating com o feedback a aplicar.
    const other = await reviewed(t, f);
    await ok(send(t, f, other.externalKey, "usar fila"), 201);
    expect(await notices(f, other.externalKey)).toEqual([
      FEEDBACK_MESSAGES.statusAcceptedPending(other.externalKey),
    ]);
  });

  it("a nota de quem aprovou aparece depois do aviso, no override e na mudança de escopo", async () => {
    const f = await healthyTenant(t);
    const lead = f.tenant.users.lead!;
    const po = f.tenant.users.po!;
    const issue = await reviewed(t, f);
    const feedback = await rejected(t, f, issue.externalKey);
    const { data } = await ok(requestOverride(t, f, feedback.id), 201);
    await ok(decideOverride(t, data[0]!.id, lead.token, "approved", "mascare o CPF no log"));
    expect(await notices(f, issue.externalKey)).toEqual([
      FEEDBACK_MESSAGES.statusOverrideApproved(lead.name, issue.externalKey),
      FEEDBACK_MESSAGES.statusDecisionNote(lead.name, "mascare o CPF no log"),
    ]);

    const other = await reviewed(t, f);
    const changed = await scopeChanged(t, f, other.externalKey);
    await setDor(t, f, other.id, "passed");
    await ok(
      decideScopeChange(
        t,
        changed.scopeChange!.id,
        po.token,
        "approved",
        "combinado com o cliente",
      ),
    );
    expect(await notices(f, other.externalKey)).toEqual([
      FEEDBACK_MESSAGES.statusScopeApproved(po.name, other.externalKey),
      FEEDBACK_MESSAGES.statusDecisionNote(po.name, "combinado com o cliente"),
    ]);
  });

  it("mudança de escopo: aguardando o PO, aprovada (com o comando) e recusada (com a nota)", async () => {
    const f = await healthyTenant(t);
    const po = f.tenant.users.po!;
    const issue = await reviewed(t, f);
    const feedback = await scopeChanged(t, f, issue.externalKey);
    await setDor(t, f, issue.id, "passed");
    expect(await notices(f, issue.externalKey)).toContain(FEEDBACK_MESSAGES.statusScopePending);
    await ok(decideScopeChange(t, feedback.scopeChange!.id, po.token, "approved"));
    expect(await notices(f, issue.externalKey)).toContain(
      FEEDBACK_MESSAGES.statusScopeApproved(po.name, issue.externalKey),
    );

    const kept = await reviewed(t, f);
    const refused = await scopeChanged(t, f, kept.externalKey);
    await setDor(t, f, kept.id, "passed");
    await ok(
      decideScopeChange(
        t,
        refused.scopeChange!.id,
        po.token,
        "rejected",
        "o e-mail é exigência legal",
      ),
    );
    const shown = await notices(f, kept.externalKey);
    expect(shown).toContain(
      FEEDBACK_MESSAGES.statusScopeRejected(po.name, "o e-mail é exigência legal"),
    );
    expect(shown).not.toContain(FEEDBACK_MESSAGES.statusScopePending);
    // Quem só lê a tarefa também vê os avisos.
    expect(await notices(f, kept.externalKey, "auditor")).toEqual(shown);
  });
});
