// Feature 012 (RF-018): envio e histórico de feedback. O julgamento roda no worker, simulado aqui
// (`FakeWorkflowQueue`): o teste diz o veredito. O motor é testado em packages/rules e apps/worker.
import { FEEDBACK_MESSAGES, feedbackListSchema, feedbackSchema } from "@issue-pilot/contracts";
import { feedbacksRepo, scopeChangesRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  findIssue,
  seedDocumentVersion,
  seedIssue,
  type TestApp,
} from "./helpers.js";
import {
  healthyTenant,
  implReview,
  issueEvents,
  listFeedback,
  moveThrough,
  NO_SCOPE,
  ok,
  resetFeedbackQueue,
  reviewed,
  ruleFinding,
  SCOPE,
  send,
  verdict,
} from "./feedback-helpers.js";
import { createRule, linkRepository } from "./spec-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetFeedbackQueue(t));

const TEXT = "usar fila em vez de cron para o reprocessamento";
/** Só os julgamentos de feedback (a preparação salva specs, que também são julgadas). */
const feedbackChecks = () =>
  t.workflowQueue.conflictChecks.filter((job) => job.subject === "feedback");
const stateOf = async (tenantId: string, issueId: string) =>
  (await findIssue(t.db, tenantId, issueId))!.state;

describe("POST /issues/{issueKey}/feedback — aceito", () => {
  it("checkpoint 1: grava o feedback, comenta com o nome do dev e leva a tarefa a spec_generating", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    t.workflowQueue.syncJobs.length = 0;
    const dev = f.tenant.users.dev!;
    const res = await send(t, f, issue.externalKey, TEXT);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const body = feedbackSchema.parse(res.body);
    expect(body).toMatchObject({
      checkpoint: "plan",
      source: "developer",
      body: TEXT,
      outcome: "accepted",
      conflicts: [],
      warningJustification: null,
      scopeChange: null,
      overrides: [],
      resultingSpecVersion: null,
      pendingApplication: true,
    });
    expect(body.author).toMatchObject({ id: dev.id, name: dev.name });
    expect(await stateOf(f.tenant.id, issue.id)).toBe("spec_generating");

    // O julgamento foi pedido ao worker com o feedback e o repositório do dev.
    expect(feedbackChecks()).toEqual([
      {
        tenantId: f.tenant.id,
        issueId: issue.id,
        repositoryId: f.repositoryId,
        subject: "feedback",
        text: TEXT,
      },
    ]);
    // O comentário leva o autor no corpo (a conta da integração é quem publica) e o id do feedback.
    expect(t.workflowQueue.commentJobs).toHaveLength(1);
    expect(t.workflowQueue.commentJobs[0]).toMatchObject({
      tenantId: f.tenant.id,
      issueId: issue.id,
      feedbackId: body.id,
      body: `Feedback de ${dev.name} (checkpoint 1): ${TEXT}`,
    });
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);

    const [submitted] = await issueEvents(t, f, "feedback.submitted", issue.id);
    expect(submitted).toMatchObject({ actorType: "user", actorId: dev.id });
    expect(submitted!.payload).toEqual({
      feedbackId: body.id,
      checkpoint: "plan",
      outcome: "accepted",
      ruleVersionIds: [],
      documentVersionIds: [],
      affectedAcceptanceCriteria: [],
      warningJustification: null,
    });
    const transitions = await issueEvents(t, f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)).toMatchObject({
      fromState: "spec_review",
      toState: "spec_generating",
      actorType: "user",
      actorId: dev.id,
      payload: { trigger: "feedback", feedbackId: body.id },
    });
    const [requested] = await issueEvents(t, f, "issue.comment_requested", issue.id);
    expect(requested!.payload).toMatchObject({
      commentId: t.workflowQueue.commentJobs[0]!.commentId,
      reason: "feedback",
    });
    // O texto do feedback nunca vai para evento.
    expect(JSON.stringify([submitted!.payload, requested!.payload])).not.toContain("fila");
    // O timeout de 2 h devolve a tarefa ao checkpoint.
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.previousState).toBe("spec_review");
  });

  it("checkpoint 2: grava e comenta, e a tarefa continua em impl_review até o delta ser salvo", async () => {
    const f = await healthyTenant(t);
    const issue = await implReview(t, f);
    t.workflowQueue.syncJobs.length = 0;
    const body = await ok(send(t, f, issue.externalKey, TEXT), 201);
    expect(body).toMatchObject({
      checkpoint: "implementation",
      outcome: "accepted",
      pendingApplication: true,
    });
    expect(await stateOf(f.tenant.id, issue.id)).toBe("impl_review");
    expect(t.workflowQueue.commentJobs[0]!.body).toBe(
      `Feedback de ${f.tenant.users.dev!.name} (checkpoint 2): ${TEXT}`,
    );
    expect(t.workflowQueue.syncFor(issue.id)).toEqual([]);
  });

  it("o header de agente não muda o autor: o feedback é sempre do dev", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const res = await call(t.baseUrl, "POST", `/issues/${issue.externalKey}/feedback`, {
      token: f.dev,
      headers: { "x-issue-pilot-agent": "spec-writer" },
      body: { repositoryId: f.repositoryId, body: TEXT },
    });
    expect(res.status).toBe(201);
    const [submitted] = await issueEvents(t, f, "feedback.submitted", issue.id);
    expect(submitted).toMatchObject({ actorType: "user", actorId: f.tenant.users.dev!.id });
  });
});

describe("POST /issues/{issueKey}/feedback — recusado por conflito", () => {
  it("regra blocker: cita a regra e a versão; nada muda na tarefa nem no Jira", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    t.workflowQueue.syncJobs.length = 0;
    t.workflowQueue.conflictResult = verdict({ conflicts: [ruleFinding(f)] });
    const body = await ok(send(t, f, issue.externalKey, "logar o CPF do cliente"), 201);
    expect(body).toMatchObject({
      outcome: "rejected_conflict",
      pendingApplication: false,
      resultingSpecVersion: null,
      conflicts: [
        {
          source: "rule",
          ruleVersionId: f.ruleVersionId,
          ruleTitle: f.ruleTitle,
          ruleVersion: 1,
          document: null,
          severity: "blocker",
          explanation: "O feedback pede para registrar o CPF nos logs.",
        },
      ],
    });
    expect(await stateOf(f.tenant.id, issue.id)).toBe("spec_review");
    expect(t.workflowQueue.commentJobs).toEqual([]);
    expect(t.workflowQueue.syncFor(issue.id)).toEqual([]);
    const [submitted] = await issueEvents(t, f, "feedback.submitted", issue.id);
    expect(submitted!.payload).toMatchObject({
      outcome: "rejected_conflict",
      ruleVersionIds: [f.ruleVersionId],
    });
    expect(JSON.stringify(submitted!.payload)).not.toContain("CPF");
  });

  it("trecho da base de conhecimento: cita o documento e a versão, e barra como blocker", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const doc = await seedDocumentVersion(t.db, f.tenant, { title: "politica-lgpd.pdf" });
    t.workflowQueue.conflictResult = verdict({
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
    const body = await ok(send(t, f, issue.externalKey, "enviar o CPF a um serviço externo"), 201);
    expect(body.outcome).toBe("rejected_conflict");
    expect(body.conflicts).toEqual([
      {
        source: "document",
        ruleVersionId: null,
        ruleTitle: null,
        ruleVersion: null,
        document: {
          documentId: doc.documentId,
          documentVersionId: doc.versionId,
          title: "politica-lgpd.pdf",
          version: 1,
        },
        severity: "blocker",
        explanation: "O documento proíbe enviar CPF a terceiros.",
      },
    ]);
    const [submitted] = await issueEvents(t, f, "feedback.submitted", issue.id);
    expect(submitted!.payload).toMatchObject({ documentVersionIds: [doc.versionId] });
  });

  it("regra warning sem justificativa (ou em branco) é recusada; com justificativa é aceita", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const rule = await createRule(t, f.tenant, "Evitar dependências novas sem ADR", "warning");
    const finding = ruleFinding(
      f,
      "warning",
      rule.currentVersionId,
      "Evitar dependências novas sem ADR",
    );
    t.workflowQueue.conflictResult = verdict({ conflicts: [finding] });
    for (const justification of [undefined, null, "   "]) {
      const refused = await ok(
        send(t, f, issue.externalKey, "adicionar a lib X", { justification }),
        201,
      );
      expect(refused).toMatchObject({
        outcome: "rejected_conflict",
        warningJustification: null,
        conflicts: [{ severity: "warning", ruleVersionId: rule.currentVersionId }],
      });
    }
    expect(await stateOf(f.tenant.id, issue.id)).toBe("spec_review");
    expect(t.workflowQueue.commentJobs).toEqual([]);

    const reason = "a lib nativa não suporta streaming";
    const accepted = await ok(
      send(t, f, issue.externalKey, "adicionar a lib X", { justification: ` ${reason} ` }),
      201,
    );
    expect(accepted).toMatchObject({
      outcome: "accepted",
      warningJustification: reason,
      conflicts: [{ severity: "warning" }],
      pendingApplication: true,
    });
    expect(t.workflowQueue.commentJobs[0]!.body).toBe(
      `Feedback de ${f.tenant.users.dev!.name} (checkpoint 1): adicionar a lib X\nJustificativa: ${reason}`,
    );
    const events = await issueEvents(t, f, "feedback.submitted", issue.id);
    expect(events.at(-1)!.payload).toMatchObject({
      outcome: "accepted",
      warningJustification: reason,
      ruleVersionIds: [rule.currentVersionId],
    });
  });

  it("conflito e mudança de escopo juntos: vale o conflito, e o escopo fica guardado para o override", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    t.workflowQueue.conflictResult = verdict({ conflicts: [ruleFinding(f)], scopeChange: SCOPE });
    const body = await ok(send(t, f, issue.externalKey, "logar o CPF e tirar o e-mail"), 201);
    expect(body).toMatchObject({ outcome: "rejected_conflict", scopeChange: null });
    expect(await stateOf(f.tenant.id, issue.id)).toBe("spec_review");
    const row = await t.db.withTenant(f.tenant.id, (tx) => feedbacksRepo.findFeedback(tx, body.id));
    expect(row!.scopeVerdict).toEqual({
      affectedAcceptanceCriteria: ["AC-2"],
      explanation: SCOPE.explanation,
    });
  });
});

describe("POST /issues/{issueKey}/feedback — mudança de escopo", () => {
  it("cria a mudança pendente, leva a tarefa a needs_info e comenta para o PO", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    t.workflowQueue.syncJobs.length = 0;
    t.workflowQueue.conflictResult = verdict({ scopeChange: SCOPE });
    const text = "não precisa mandar e-mail de confirmação";
    const body = await ok(send(t, f, issue.externalKey, text), 201);
    expect(body).toMatchObject({ outcome: "scope_change", pendingApplication: false });
    expect(body.scopeChange).toMatchObject({
      issueKey: issue.externalKey,
      projectId: f.projectId,
      feedbackId: body.id,
      feedbackBody: text,
      checkpoint: "plan",
      affectedAcceptanceCriteria: ["AC-2"],
      explanation: SCOPE.explanation,
      status: "pending",
      decidedBy: null,
      decidedAt: null,
      note: null,
    });
    expect(await stateOf(f.tenant.id, issue.id)).toBe("needs_info");
    const pending = await t.db.withTenant(f.tenant.id, (tx) =>
      scopeChangesRepo.findPendingByIssue(tx, issue.id),
    );
    expect(pending).toMatchObject({ id: body.scopeChange!.id, returnState: "spec_review" });

    expect(t.workflowQueue.commentJobs).toHaveLength(1);
    expect(t.workflowQueue.commentJobs[0]!.body).toBe(
      `O feedback "${text}" muda o escopo (AC-2): O feedback dispensa o que o AC-2 exige. PO, valide no Issue-Pilot ou ajuste a tarefa.`,
    );
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
    const transitions = await issueEvents(t, f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)).toMatchObject({
      fromState: "spec_review",
      toState: "needs_info",
      actorType: "system",
      payload: { trigger: "scope_change", feedbackId: body.id },
    });
    const [submitted] = await issueEvents(t, f, "feedback.submitted", issue.id);
    expect(submitted!.payload).toMatchObject({
      outcome: "scope_change",
      affectedAcceptanceCriteria: ["AC-2"],
    });
    const [requested] = await issueEvents(t, f, "issue.comment_requested", issue.id);
    expect(requested!.payload).toMatchObject({ reason: "scope_change" });
  });

  it("no checkpoint 2 a tarefa sai de impl_review, que fica gravado como origem", async () => {
    const f = await healthyTenant(t);
    const issue = await implReview(t, f);
    t.workflowQueue.conflictResult = verdict({ scopeChange: SCOPE });
    const body = await ok(send(t, f, issue.externalKey, "não precisa de e-mail"), 201);
    expect(body.scopeChange).toMatchObject({ checkpoint: "implementation", status: "pending" });
    expect(await stateOf(f.tenant.id, issue.id)).toBe("needs_info");
    const pending = await t.db.withTenant(f.tenant.id, (tx) =>
      scopeChangesRepo.findPendingByIssue(tx, issue.id),
    );
    expect(pending!.returnState).toBe("impl_review");
  });
});

describe("POST /issues/{issueKey}/feedback — recusas", () => {
  it("texto vazio ou só com espaços: 400 com o texto da spec, sem julgamento", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    for (const body of ["", "   \n"]) {
      const res = await send(t, f, issue.externalKey, body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: "VALIDATION_ERROR",
        message: FEEDBACK_MESSAGES.empty,
      });
    }
    const missingRepository = await call(
      t.baseUrl,
      "POST",
      `/issues/${issue.externalKey}/feedback`,
      {
        token: f.dev,
        body: { body: TEXT },
      },
    );
    expect(missingRepository.status).toBe(400);
    expect(feedbackChecks()).toEqual([]);
  });

  it("401 sem token; 403 sem pipeline.execute; 404 fora dos projetos do usuário ou tarefa inexistente", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const path = `/issues/${issue.externalKey}/feedback`;
    const body = { repositoryId: f.repositoryId, body: TEXT };
    expect((await call(t.baseUrl, "POST", path, { body })).status).toBe(401);
    for (const user of ["po", "auditor", "admin"]) {
      const res = await send(t, f, issue.externalKey, TEXT, { token: f.tenant.users[user]!.token });
      expect(res.status, user).toBe(403);
      expect(res.body.code).toBe("FORBIDDEN");
    }
    const outside = await send(t, f, issue.externalKey, TEXT, {
      token: f.tenant.users.devCrm!.token,
    });
    expect(outside.status).toBe(404);
    expect((await send(t, f, "PAG-99999", TEXT)).status).toBe(404);
    expect(feedbackChecks()).toEqual([]);
  });

  it("fora de checkpoint: 409 INVALID_TRANSITION com o texto da spec, sem julgamento", async () => {
    const f = await healthyTenant(t);
    for (const state of ["ready", "spec_generating", "implementing", "needs_info"] as const) {
      const issue = await seedIssue(t.db, f.tenant, "Pagamentos", state);
      const res = await send(t, f, issue.externalKey, TEXT);
      expect(res.status, state).toBe(409);
      expect(res.body).toMatchObject({
        code: "INVALID_TRANSITION",
        message: FEEDBACK_MESSAGES.wrongState,
      });
    }
    expect(feedbackChecks()).toEqual([]);
  });

  it("tarefa sem spec e repositório de outro projeto: 409; repositório desconhecido: 404", async () => {
    const f = await healthyTenant(t);
    const noSpec = await seedIssue(t.db, f.tenant, "Pagamentos", "spec_review");
    const res = await send(t, f, noSpec.externalKey, TEXT);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: FEEDBACK_MESSAGES.noSpec(noSpec.externalKey),
    });
    const issue = await reviewed(t, f);
    const other = await linkRepository(t, f.tenant, "CRM", "acme/checkout");
    const wrong = await send(t, f, issue.externalKey, TEXT, { repositoryId: other });
    expect(wrong.status).toBe(409);
    expect(wrong.body.code).toBe("CONFLICT");
    expect((await send(t, f, issue.externalKey, TEXT, { repositoryId: uuidv7() })).status).toBe(
      404,
    );
    expect(feedbackChecks()).toEqual([]);
  });

  it("validação indisponível ou fora do prazo: 503 e nada é gravado", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    for (const status of ["unavailable", "timeout"] as const) {
      t.workflowQueue.conflictResult = { status };
      const res = await send(t, f, issue.externalKey, TEXT);
      expect(res.status, status).toBe(503);
      expect(res.body.message).toBe(FEEDBACK_MESSAGES.conflictCheckUnavailable);
    }
    expect((await ok(listFeedback(t, f, issue.externalKey))).data).toEqual([]);
    expect(await stateOf(f.tenant.id, issue.id)).toBe("spec_review");
    expect(t.workflowQueue.commentJobs).toEqual([]);
  });

  it("fila do comentário fora: 503 e nada é gravado (a repetição reaproveita o veredito)", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    t.workflowQueue.failComments = true;
    const res = await send(t, f, issue.externalKey, TEXT);
    expect(res.status).toBe(503);
    expect((await ok(listFeedback(t, f, issue.externalKey))).data).toEqual([]);
    expect(await stateOf(f.tenant.id, issue.id)).toBe("spec_review");
    expect(await issueEvents(t, f, "feedback.submitted", issue.id)).toEqual([]);
    // Recusado por conflito não comenta: a fila fora não atrapalha.
    t.workflowQueue.conflictResult = verdict({ conflicts: [ruleFinding(f)] });
    expect((await send(t, f, issue.externalKey, "logar o CPF")).status).toBe(201);
  });

  it("a tarefa saiu do checkpoint durante o julgamento: 409, nada gravado e o comentário retirado", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    t.workflowQueue.onConflictCheck = async () => {
      await moveThrough(t, f, (await findIssue(t.db, f.tenant.id, issue.id))!, ["spec_approved"]);
    };
    const res = await send(t, f, issue.externalKey, TEXT);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "INVALID_TRANSITION",
      message: FEEDBACK_MESSAGES.wrongState,
    });
    expect((await ok(listFeedback(t, f, issue.externalKey))).data).toEqual([]);
    expect(await stateOf(f.tenant.id, issue.id)).toBe("spec_approved");
    expect(t.workflowQueue.cancelledComments).toEqual(
      t.workflowQueue.commentJobs.map((job) => job.commentId),
    );
  });

  it("dois envios ao mesmo tempo no checkpoint 1: só um é aceito", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const results = await Promise.all([
      send(t, f, issue.externalKey, "primeiro"),
      send(t, f, issue.externalKey, "segundo"),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect((await ok(listFeedback(t, f, issue.externalKey))).data).toHaveLength(1);
    expect(await stateOf(f.tenant.id, issue.id)).toBe("spec_generating");
  });
});

describe("GET /issues/{issueKey}/feedback", () => {
  it("histórico do mais novo para o mais antigo, para quem enxerga a tarefa", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    t.workflowQueue.conflictResult = verdict({ conflicts: [ruleFinding(f)] });
    const first = await ok(send(t, f, issue.externalKey, "logar o CPF"), 201);
    t.workflowQueue.conflictResult = verdict({ scopeChange: NO_SCOPE });
    const second = await ok(send(t, f, issue.externalKey, TEXT), 201);
    const res = await listFeedback(t, f, issue.externalKey);
    expect(res.status).toBe(200);
    const { data } = feedbackListSchema.parse(res.body);
    expect(data.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(data.map((item) => item.outcome)).toEqual(["accepted", "rejected_conflict"]);
    // Leitura: algum papel no projeto basta (PO e Auditor também leem).
    for (const user of ["po", "auditor", "admin"]) {
      const read = await listFeedback(t, f, issue.externalKey, f.tenant.users[user]!.token);
      expect(read.status, user).toBe(200);
    }
    const outside = await listFeedback(t, f, issue.externalKey, f.tenant.users.devCrm!.token);
    expect(outside.status).toBe(404);
    expect((await call(t.baseUrl, "GET", `/issues/${issue.externalKey}/feedback`)).status).toBe(
      401,
    );
  });
});
