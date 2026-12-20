// Feature 009 (RF-014): transições pela máquina de estados e comentários no issue tracker.
import { issueSchema, WORKFLOW_MESSAGES } from "@issue-pilot/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  findIssue,
  issueCliToken,
  seedIssue,
  seedTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

const newTenant = () =>
  seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos", "CRM"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      lead: { roles: [{ roleKey: "tech_lead" }] },
      dev: { roles: [{ roleKey: "developer" }] },
      devPag: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
      po: { roles: [{ roleKey: "po" }] },
      poPag: { roles: [{ roleKey: "po", project: "Pagamentos" }] },
      auditor: { roles: [{ roleKey: "auditor" }] },
    },
  });

const transition = (key: string, to: string, token: string, extra: Record<string, unknown> = {}) =>
  call(t.baseUrl, "POST", `/issues/${key}/transitions`, { token, body: { to, ...extra } });

describe("POST /issues/{issueKey}/transitions", () => {
  it("transição válida: estado, evento e job de sincronização", async () => {
    const acme = await newTenant();
    // Aprovar o plano tem rota própria (011), e a ida a `implementing` exige repositório e branch (013).
    const issue = await seedIssue(t.db, acme, "Pagamentos", "spec_review");
    const res = await transition(issue.externalKey, "spec_generating", acme.users.dev!.token, {
      reason: "Plano revisado.",
    });
    expect(res.status).toBe(200);
    expect(issueSchema.parse(res.body)).toMatchObject({
      id: issue.id,
      key: issue.externalKey,
      projectId: acme.projects.Pagamentos,
      state: "spec_generating",
      externalSyncStatus: "pending",
      type: "feature",
    });
    const row = await findIssue(t.db, acme.id, issue.id);
    expect(row).toMatchObject({ state: "spec_generating", externalSyncStatus: "pending" });
    const events = (await eventsOf(t.db, acme.id, "issue.transitioned")).filter(
      (e) => e.issueId === issue.id,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      fromState: "spec_review",
      toState: "spec_generating",
      actorType: "user",
      actorId: acme.users.dev!.id,
      projectId: acme.projects.Pagamentos,
      payload: { trigger: "api", reason: "Plano revisado." },
    });
    expect(t.workflowQueue.syncFor(issue.id)).toEqual([{ tenantId: acme.id, issueId: issue.id }]);
  });

  it.each([
    ["needs_info", "spec_approved"],
    ["spec_review", "pr_draft"],
    // Desde a 014, `quality_check → done` existe (webhook, PR mergeado fora da revisão): o exemplo mudou.
    ["spec_review", "done"],
  ] as const)("transição inválida %s → %s: 409 com a mensagem da spec", async (from, to) => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", from);
    const res = await transition(issue.externalKey, to, acme.users.dev!.token);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: "INVALID_TRANSITION",
      message: `Não é possível passar de ${from} para ${to}.`,
    });
    expect((await findIssue(t.db, acme.id, issue.id))?.state).toBe(from);
    expect(t.workflowQueue.syncFor(issue.id)).toEqual([]);
  });

  it("transição de outro ator: 403 e nada muda", async () => {
    const acme = await newTenant();
    const byWebhook = await seedIssue(t.db, acme, "Pagamentos", "in_code_review");
    const bySystem = await seedIssue(t.db, acme, "Pagamentos", "quality_check");
    const byAgent = await seedIssue(t.db, acme, "Pagamentos", "implementing");
    for (const [issue, to] of [
      [byWebhook, "done"],
      [bySystem, "impl_review"],
      [byAgent, "quality_check"],
    ] as const) {
      const res = await transition(issue.externalKey, to, acme.users.lead!.token);
      expect(res.status, to).toBe(403);
      expect(res.body).toEqual({ code: "FORBIDDEN", message: WORKFLOW_MESSAGES.actorNotAllowed });
      expect((await findIssue(t.db, acme.id, issue.id))?.state).toBe(issue.state);
    }
    const events = await eventsOf(t.db, acme.id, "issue.transitioned");
    expect(events).toEqual([]);
  });

  it("agente: só o agente da transição, pelo token de CLI; o evento sai em nome do dev", async () => {
    const acme = await newTenant();
    const cli = await issueCliToken(t.baseUrl, acme.users.dev!.token);
    const agentCall = (key: string, to: string, agent: string) =>
      call(t.baseUrl, "POST", `/issues/${key}/transitions`, {
        token: cli.token,
        body: { to },
        headers: { "X-Issue-Pilot-Agent": agent },
      });
    const issue = await seedIssue(t.db, acme, "Pagamentos", "implementing");
    expect((await agentCall(issue.externalKey, "quality_check", "spec-writer")).status).toBe(403);
    const res = await agentCall(issue.externalKey, "quality_check", "implementer");
    expect(res.status).toBe(200);
    const [event] = (await eventsOf(t.db, acme.id, "issue.transitioned")).filter(
      (e) => e.issueId === issue.id,
    );
    expect(event).toMatchObject({
      actorType: "agent",
      actorId: "implementer",
      onBehalfOfUserId: acme.users.dev!.id,
    });
    // O agente não faz as transições do dev (ex. regenerar a spec).
    const review = await seedIssue(t.db, acme, "Pagamentos", "spec_review");
    expect((await agentCall(review.externalKey, "spec_generating", "spec-writer")).status).toBe(
      403,
    );
    // Sem o header, o token de CLI é o próprio dev.
    const asDev = await call(t.baseUrl, "POST", `/issues/${review.externalKey}/transitions`, {
      token: cli.token,
      body: { to: "spec_generating" },
    });
    expect(asDev.status).toBe(200);
  });

  it("feature 011: salvar a spec e aprovar o plano só pelas rotas próprias; aqui, 403 com ou sem o header", async () => {
    const acme = await newTenant();
    const cli = await issueCliToken(t.baseUrl, acme.users.dev!.token);
    const refused = { code: "FORBIDDEN", message: "Você não pode fazer esta transição." };
    // O header do agente é autodeclarado: antes, bastava mandá-lo para levar a tarefa a `spec_review` sem spec.
    const generating = await seedIssue(t.db, acme, "Pagamentos", "spec_generating");
    for (const headers of [{ "X-Issue-Pilot-Agent": "spec-writer" }, undefined]) {
      const res = await call(t.baseUrl, "POST", `/issues/${generating.externalKey}/transitions`, {
        token: cli.token,
        body: { to: "spec_review" },
        headers,
      });
      expect(res.status).toBe(403);
      expect(res.body).toEqual(refused);
    }
    const review = await seedIssue(t.db, acme, "Pagamentos", "spec_review");
    for (const token of [cli.token, acme.users.dev!.token]) {
      const res = await transition(review.externalKey, "spec_approved", token);
      expect(res.status).toBe(403);
      expect(res.body).toEqual(refused);
    }
    expect((await findIssue(t.db, acme.id, generating.id))!.state).toBe("spec_generating");
    expect((await findIssue(t.db, acme.id, review.id))!.state).toBe("spec_review");
    expect(
      (await eventsOf(t.db, acme.id, "issue.transitioned")).filter((e) =>
        [generating.id, review.id].includes(e.issueId ?? ""),
      ),
    ).toEqual([]);
  });

  it.each(["needs_info", "spec_generating", "spec_approved", "implementing", "done"] as const)(
    "feature 011: pedir spec_generating a partir de %s responde o texto da spec",
    async (from) => {
      const acme = await newTenant();
      const issue = await seedIssue(t.db, acme, "Pagamentos", from);
      const res = await transition(issue.externalKey, "spec_generating", acme.users.dev!.token);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        code: "INVALID_TRANSITION",
        message: "A spec só pode ser gerada nos estados ready, spec_review ou escalated.",
      });
    },
  );

  it("efeitos: previous_state ao entrar em spec_generating", async () => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", "escalated");
    const res = await transition(issue.externalKey, "spec_generating", acme.users.dev!.token);
    expect(res.status).toBe(200);
    expect(await findIssue(t.db, acme.id, issue.id)).toMatchObject({
      state: "spec_generating",
      previousState: "escalated",
    });
  });

  it("permissão: sem pipeline.execute em lugar nenhum, 403 antes do corpo; sem ela no projeto, 403; projeto que não enxerga, 404", async () => {
    const acme = await newTenant();
    const pag = await seedIssue(t.db, acme, "Pagamentos", "ready");
    const crm = await seedIssue(t.db, acme, "CRM", "ready", { externalKey: `CRM-${Date.now()}` });
    for (const label of ["po", "auditor"]) {
      const res = await call(t.baseUrl, "POST", `/issues/${pag.externalKey}/transitions`, {
        token: acme.users[label]!.token,
        body: { to: "não é estado" },
      });
      expect(res.status, label).toBe(403);
    }
    // Developer só de Pagamentos: a tarefa do CRM não existe para ele.
    const hidden = await transition(crm.externalKey, "spec_generating", acme.users.devPag!.token);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toMatchObject({ code: "NOT_FOUND" });
    const own = await transition(pag.externalKey, "spec_generating", acme.users.devPag!.token);
    expect(own.status).toBe(200);
    expect((await findIssue(t.db, acme.id, crm.id))?.state).toBe("ready");
  });

  it("tarefa de outro tenant ou inexistente: 404; sem login: 401", async () => {
    const [acme, globex] = [await newTenant(), await newTenant()];
    const issue = await seedIssue(t.db, acme, "Pagamentos", "ready", {
      externalKey: `ACME-${Date.now()}`,
    });
    const other = await transition(issue.externalKey, "spec_generating", globex.users.dev!.token);
    expect(other.status).toBe(404);
    expect((await transition("PAG-999999", "ready", acme.users.dev!.token)).status).toBe(404);
    const anonymous = await call(t.baseUrl, "POST", `/issues/${issue.externalKey}/transitions`, {
      body: { to: "spec_generating" },
    });
    expect(anonymous.status).toBe(401);
    expect((await findIssue(t.db, acme.id, issue.id))?.state).toBe("ready");
  });

  it("corpo e chave inválidos: 400", async () => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", "ready");
    const token = acme.users.dev!.token;
    expect((await transition(issue.externalKey, "inexistente", token)).status).toBe(400);
    const long = await transition(issue.externalKey, "spec_generating", token, {
      reason: "x".repeat(2001),
    });
    expect(long.status).toBe(400);
    expect((await transition("chave-ruim", "spec_generating", token)).status).toBe(400);
  });
});

describe("POST /issues/{issueKey}/comments", () => {
  const comment = (key: string, body: unknown, token: string) =>
    call(t.baseUrl, "POST", `/issues/${key}/comments`, { token, body: { body } });

  it("202: job com o texto e evento sem o texto", async () => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", "spec_review");
    const text = "Plano aprovado, seguimos para a implementação.";
    const res = await comment(issue.externalKey, text, acme.users.dev!.token);
    expect(res.status).toBe(202);
    const jobs = t.workflowQueue.commentJobs.filter((job) => job.issueId === issue.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ tenantId: acme.id, body: text });
    const [event] = (await eventsOf(t.db, acme.id, "issue.comment_requested")).filter(
      (e) => e.issueId === issue.id,
    );
    expect(event).toMatchObject({
      actorType: "user",
      actorId: acme.users.dev!.id,
      payload: { commentId: jobs[0]!.commentId, length: text.length },
    });
    expect(JSON.stringify(event!.payload)).not.toContain("Plano aprovado");
  });

  it("fila fora do ar: 503, sem evento", async () => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", "spec_review");
    t.workflowQueue.failComments = true;
    try {
      const res = await comment(issue.externalKey, "Olá", acme.users.dev!.token);
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        code: "SERVICE_UNAVAILABLE",
        message: WORKFLOW_MESSAGES.commentQueueUnavailable,
      });
    } finally {
      t.workflowQueue.failComments = false;
    }
    const events = (await eventsOf(t.db, acme.id, "issue.comment_requested")).filter(
      (e) => e.issueId === issue.id,
    );
    expect(events).toEqual([]);
  });

  it("validação e permissão", async () => {
    const acme = await newTenant();
    const pag = await seedIssue(t.db, acme, "Pagamentos", "ready");
    const crm = await seedIssue(t.db, acme, "CRM", "ready", { externalKey: `CRM-${Date.now()}` });
    const token = acme.users.dev!.token;
    expect((await comment(pag.externalKey, "", token)).status).toBe(400);
    expect((await comment(pag.externalKey, "x".repeat(20001), token)).status).toBe(400);
    expect((await comment(pag.externalKey, "Olá", acme.users.po!.token)).status).toBe(403);
    expect((await comment(crm.externalKey, "Olá", acme.users.devPag!.token)).status).toBe(404);
    expect((await comment("PAG-999999", "Olá", token)).status).toBe(404);
  });
});

describe("segunda revisão independente (feature 009)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("transição de tarefa com responsável: a resposta traz o assignee (User sem os papéis)", async () => {
    const acme = await newTenant();
    const dev = acme.users.dev!;
    const issue = await seedIssue(t.db, acme, "Pagamentos", "spec_review", {
      assigneeUserId: dev.id,
    });
    const res = await transition(issue.externalKey, "spec_generating", dev.token);
    expect(res.status).toBe(200);
    const body = issueSchema.parse(res.body);
    expect(body.assignee).toMatchObject({ id: dev.id, status: "active" });
    expect(body.assignee).not.toHaveProperty("roleAssignments");

    const free = await seedIssue(t.db, acme, "Pagamentos", "spec_review");
    const res2 = await transition(free.externalKey, "spec_generating", dev.token);
    expect(issueSchema.parse(res2.body).assignee).toBeNull();
  });

  it("comentário cujo evento não é gravado depois do job na fila: job retirado, 500, sem evento", async () => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", "spec_review");
    // Depois de o job entrar na fila, a próxima transação da requisição (a do evento) falha.
    let failNext = false;
    const enqueue = t.workflowQueue.enqueueComment.bind(t.workflowQueue);
    vi.spyOn(t.workflowQueue, "enqueueComment").mockImplementation(async (job) => {
      await enqueue(job);
      failNext = true;
    });
    const withTenant = t.db.withTenant.bind(t.db);
    vi.spyOn(t.db, "withTenant").mockImplementation((tenantId, fn) => {
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error("banco fora do ar"));
      }
      return withTenant(tenantId, fn);
    });
    const res = await call(t.baseUrl, "POST", `/issues/${issue.externalKey}/comments`, {
      token: acme.users.dev!.token,
      body: { body: "Olá" },
    });
    vi.restoreAllMocks();
    expect(res.status).toBe(500);
    const [job] = t.workflowQueue.commentJobs.filter((j) => j.issueId === issue.id);
    expect(job).toBeDefined();
    expect(t.workflowQueue.cancelledComments).toEqual(expect.arrayContaining([job!.commentId]));
    const events = (await eventsOf(t.db, acme.id, "issue.comment_requested")).filter(
      (e) => e.issueId === issue.id,
    );
    expect(events).toEqual([]);
  });
});
