// Feature 015 (RF-025): trilha de auditoria. `GET /audit-events` (lista com filtros, permissão e escopo) e
// `GET /audit-events/{eventId}` (o evento com o que ele cita resolvido, ADR-0019). O histórico é feito pela
// API, com os helpers das features 011 a 013; a rota só lê.
import {
  AUDIT_MESSAGES,
  auditActorListSchema,
  auditEventDetailSchema,
  auditEventListSchema,
  type AuditActorList,
  type AuditEventDetail,
  type AuditEventList,
  type DomainEvent,
  type Feedback,
  type Override,
} from "@issue-pilot/contracts";
import { appendEvent, identityRepo, type IssueRow } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  issueCliToken,
  seedDocumentVersion,
  seedTenant,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";
import {
  decideOverride,
  decideScopeChange,
  healthyTenant,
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
import { COMMIT, inGates, record } from "./gates-helpers.js";

type Problem = { code?: string; message?: string };
type ListBody = AuditEventList & Problem;
type DetailBody = AuditEventDetail & Problem;

let t: TestApp;
let f: SpecFixture;
let other: SeededTenant;
let startedAt: Date;
/** Tarefa com feedback recusado e override aprovado. */
let a: IssueRow;
/** Tarefa com mudança de escopo recusada. */
let b: IssueRow;
/** Tarefa com um gate registrado pelo `acceptance-verifier`. */
let c: IssueRow;
let rejectedFeedback: Feedback;
let documentFeedback: Feedback;
let override: Override;
let foreignEventId: string;
let legacyCrmEventId: string;

const token = (user: string) => f.tenant.users[user]!.token;
const userId = (user: string) => f.tenant.users[user]!.id;
const DOC_EXPLANATION = "O documento proíbe enviar CPF a terceiros.";

const list = (query: Record<string, string> = {}, as = "auditor") =>
  call<ListBody>(t.baseUrl, "GET", `/audit-events?${new URLSearchParams(query).toString()}`, {
    token: token(as),
  });
const get = (eventId: string, as = "auditor") =>
  call<DetailBody>(t.baseUrl, "GET", `/audit-events/${eventId}`, { token: token(as) });

/** Todos os eventos que a pessoa enxerga com esses filtros, do mais antigo para o mais novo. */
async function all(query: Record<string, string> = {}, as = "auditor"): Promise<DomainEvent[]> {
  const events: DomainEvent[] = [];
  for (let page = 1; ; page += 1) {
    const body = await ok(
      list({ order: "asc", ...query, page: String(page), pageSize: "100" }, as),
    );
    events.push(...body.data);
    if (events.length >= body.meta.total || body.data.length === 0) return events;
  }
}

const ofType = (events: DomainEvent[], eventType: string) =>
  events.filter((event) => event.eventType === eventType);
const one = (events: DomainEvent[], eventType: string): DomainEvent => {
  const found = ofType(events, eventType);
  expect(found.length, eventType).toBeGreaterThan(0);
  return found.at(-1)!;
};

beforeAll(async () => {
  t = await createTestApp();
  startedAt = new Date(Date.now() - 1000);
  f = await healthyTenant(t);
  resetFeedbackQueue(t);

  a = await reviewed(t, f);
  rejectedFeedback = await rejected(t, f, a.externalKey);
  const requested = await ok(requestOverride(t, f, rejectedFeedback.id), 201);
  override = await ok(
    decideOverride(t, requested.data[0]!.id, token("lead"), "approved", "só neste caso"),
  );

  b = await reviewed(t, f);
  await setDor(t, f, b.id, "passed");
  const scope = await scopeChanged(t, f, b.externalKey);
  await ok(
    decideScopeChange(t, scope.scopeChange!.id, token("po"), "rejected", "o e-mail continua"),
  );
  // De volta ao checkpoint: um feedback que contraria um documento da base (sem regra).
  const doc = await seedDocumentVersion(t.db, f.tenant, { title: "politica-lgpd.pdf" });
  t.workflowQueue.conflictResult = verdict({
    conflicts: [],
    documentConflicts: [
      {
        documentId: doc.documentId,
        documentVersionId: doc.versionId,
        title: "politica-lgpd.pdf",
        version: 1,
        explanation: DOC_EXPLANATION,
      },
    ],
  });
  documentFeedback = await ok(send(t, f, b.externalKey, "enviar o CPF ao parceiro"), 201);
  t.workflowQueue.conflictResult = verdict();

  c = await inGates(t, f);
  await ok(
    record(t, f, c.externalKey, "acceptance_verifier", {
      summary: "Todos os critérios têm evidência.",
    }),
    201,
  );

  // Projeto CRM: um evento novo (com a coluna) e um como os de antes da 015 (projeto só no payload).
  await ok(
    call(t.baseUrl, "PATCH", `/projects/${f.tenant.projects.CRM}`, {
      token: f.admin,
      body: { name: "CRM", issueTrackerProjectKey: `CRM${Math.floor(Math.random() * 1e6)}` },
    }),
  );
  legacyCrmEventId = await t.db.withTenant(f.tenant.id, (tx) =>
    appendEvent(tx, {
      tenantId: f.tenant.id,
      eventType: "repository.unlinked",
      actorType: "user",
      actorId: userId("admin"),
      payload: { repositoryId: uuidv7(), projectId: f.tenant.projects.CRM, fullName: "acme/crm" },
    }),
  );

  other = await seedTenant(t.db, {
    name: "Globex",
    users: { auditor: { roles: [{ roleKey: "auditor" }] } },
  });
  foreignEventId = await t.db.withTenant(other.id, (tx) =>
    appendEvent(tx, {
      tenantId: other.id,
      eventType: "tenant.settings_updated",
      actorType: "user",
      actorId: other.users.auditor!.id,
      payload: { changes: { gateIterationLimit: 5 } },
    }),
  );
}, 120_000);

afterAll(() => t.close());

describe("GET /audit-events — lista e filtros", () => {
  it("linha do tempo de uma tarefa: do mais antigo para o mais novo, com ator, versão da spec e regra citada", async () => {
    const res = await list({ issueKey: a.externalKey });
    expect(res.status).toBe(200);
    expect(auditEventListSchema.safeParse(res.body).error).toBeUndefined();
    const events = res.body.data;
    expect(res.body.meta).toEqual({ page: 1, pageSize: 20, total: events.length });
    const types = events.map((event) => event.eventType);
    const order = [
      "spec.version_created",
      "feedback.submitted",
      "override.requested",
      "override.decided",
    ];
    expect(types.filter((type) => order.includes(type))).toEqual(order);
    const times = events.map((event) => Date.parse(event.occurredAt));
    expect(times).toEqual([...times].sort((x, y) => x - y));
    for (const event of events) {
      expect(event.issueKey).toBe(a.externalKey);
      expect(event.projectId).toBe(f.projectId);
    }

    const spec = one(events, "spec.version_created");
    expect(spec).toMatchObject({
      actorType: "agent",
      actorId: "spec-writer",
      actorName: null,
      onBehalfOf: { id: userId("dev"), name: "Dev" },
      specVersion: 1,
    });
    const feedback = one(events, "feedback.submitted");
    expect(feedback).toMatchObject({
      actorType: "user",
      actorId: userId("dev"),
      actorName: "Dev",
      onBehalfOf: null,
      ruleVersionIds: [f.ruleVersionId],
    });
    expect(feedback.citedRules).toEqual([
      expect.objectContaining({ ruleVersionId: f.ruleVersionId, title: f.ruleTitle, version: 1 }),
    ]);
    expect(feedback.payload).toMatchObject({ feedbackId: rejectedFeedback.id });
    const decided = one(events, "override.decided");
    expect(decided).toMatchObject({ actorName: "Lead", citedRules: [{ title: f.ruleTitle }] });
    const transition = one(events, "issue.transitioned");
    expect(transition.fromState).not.toBeNull();
    expect(transition.toState).not.toBeNull();
    expect(transition.citedRules).toEqual([]);
  });

  it("sem tarefa no filtro, do mais novo para o mais antigo; `order` troca", async () => {
    const newest = await ok(list({ pageSize: "100" }));
    const times = newest.data.map((event) => Date.parse(event.occurredAt));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    const oldest = await ok(list({ pageSize: "100", order: "asc" }));
    expect(oldest.data.map((event) => event.id)).toEqual(
      [...newest.data].reverse().map((event) => event.id),
    );
    const timeline = await ok(list({ issueKey: a.externalKey, order: "desc" }));
    const desc = timeline.data.map((event) => BigInt(event.id));
    expect(desc).toEqual([...desc].sort((x, y) => (x < y ? 1 : -1)));
  });

  it("pagina com o total do filtro", async () => {
    const everything = await all({ issueKey: a.externalKey });
    const first = await ok(list({ issueKey: a.externalKey, pageSize: "2" }));
    const second = await ok(list({ issueKey: a.externalKey, pageSize: "2", page: "2" }));
    expect(first.meta).toEqual({ page: 1, pageSize: 2, total: everything.length });
    expect([...first.data, ...second.data].map((event) => event.id)).toEqual(
      everything.slice(0, 4).map((event) => event.id),
    );
  });

  it("filtra por tipo e por período", async () => {
    const decisions = await all({ eventType: "override.decided" });
    expect(decisions.length).toBeGreaterThan(0);
    expect(new Set(decisions.map((event) => event.eventType))).toEqual(
      new Set(["override.decided"]),
    );
    const period = {
      from: startedAt.toISOString(),
      to: new Date(Date.now() + 60_000).toISOString(),
    };
    expect((await all({ eventType: "override.decided", ...period })).length).toBe(decisions.length);
    expect((await ok(list({ from: new Date(Date.now() + 60_000).toISOString() }))).meta.total).toBe(
      0,
    );
    expect((await ok(list({ to: "2020-01-31T03:00:00.000Z" }))).data).toEqual([]);
  });

  it("filtra por pessoa (com o que um agente fez em nome dela) e por agente", async () => {
    const byDev = await all({ actorId: userId("dev"), issueKey: c.externalKey });
    expect(byDev.length).toBeGreaterThan(0);
    for (const event of byDev)
      expect(event.actorId === userId("dev") || event.onBehalfOf?.id === userId("dev")).toBe(true);
    expect(byDev.map((event) => event.actorId)).toContain("acceptance-verifier");
    expect(byDev.map((event) => event.actorId)).toContain(userId("dev"));

    const byAgent = await all({ actorId: "acceptance-verifier" });
    expect(byAgent).toHaveLength(1);
    expect(byAgent[0]).toMatchObject({
      eventType: "gate.recorded",
      actorType: "agent",
      onBehalfOf: { id: userId("dev"), name: "Dev" },
      issueKey: c.externalKey,
    });
    // O PO só decidiu a mudança de escopo: a decisão e a transição que ela provocou.
    const byPo = (await all({ actorId: userId("po") })).map((event) => event.eventType);
    expect(byPo.sort()).toEqual(["issue.transitioned", "scope_change.decided"]);
  });

  it("filtra por projeto", async () => {
    const crm = await all({ projectId: f.tenant.projects.CRM! });
    expect(crm.map((event) => event.eventType).sort()).toEqual([
      "project.updated",
      "repository.unlinked",
    ]);
    const payments = await all({ projectId: f.projectId });
    expect(payments.length).toBeGreaterThan(crm.length);
    expect(payments.map((event) => event.id)).not.toContain(legacyCrmEventId);
  });

  it("tarefa que não existe: lista vazia", async () => {
    const res = await ok(list({ issueKey: "NAO-1" }));
    expect(res).toEqual({ data: [], meta: { page: 1, pageSize: 20, total: 0 } });
  });

  it("400 para filtro inválido e 404 para projeto que não existe", async () => {
    const invalid: Array<Record<string, string>> = [
      { eventType: "issue.deleted" },
      { order: "newest" },
      { projectId: "pagamentos" },
      { from: "ontem" },
      { pageSize: "0" },
      { from: "2026-12-20T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" },
    ];
    for (const query of invalid) {
      const res = await list(query);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    }
    const missing = await list({ projectId: uuidv7() });
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({
      code: "NOT_FOUND",
      message: AUDIT_MESSAGES.projectNotFound,
    });
  });
});

describe("GET /audit-events — permissão e escopo", () => {
  it("Auditor, Tenant Admin e Tech Lead leem; PO e Developer recebem 403; sem credencial, 401", async () => {
    for (const user of ["auditor", "admin", "lead"])
      expect((await list({}, user)).status, user).toBe(200);
    for (const user of ["po", "dev", "devCrm"]) {
      const res = await list({}, user);
      expect(res.status, user).toBe(403);
      expect(res.body.code).toBe("FORBIDDEN");
      // A permissão vem antes da validação da query.
      expect((await list({ eventType: "issue.deleted" }, user)).status).toBe(403);
      expect((await get("1", user)).status).toBe(403);
    }
    expect((await call(t.baseUrl, "GET", "/audit-events")).status).toBe(401);
  });

  it("token de CLI segue as permissões da pessoa", async () => {
    const dev = await issueCliToken(t.baseUrl, f.dev);
    const denied = await call<Problem>(t.baseUrl, "GET", "/audit-events", { token: dev.token });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("FORBIDDEN");
    const lead = await issueCliToken(t.baseUrl, token("lead"));
    expect((await call(t.baseUrl, "GET", "/audit-events", { token: lead.token })).status).toBe(200);
  });

  it("Tech Lead só de um projeto: os eventos dele (novos e antigos) e os de regra do tenant", async () => {
    const mine = await all({}, "leadCrm");
    const crm = f.tenant.projects.CRM!;
    for (const event of mine) {
      if (event.projectId === crm) continue;
      expect(event.projectId, event.eventType).toBeNull();
      if (event.id === legacyCrmEventId) continue;
      expect(event.eventType).toMatch(/^rule\./);
    }
    const types = mine.map((event) => event.eventType);
    expect(types).toContain("project.updated");
    expect(types).toContain("repository.unlinked");
    expect(types).toContain("rule.version_created");
    for (const hidden of ["integration.connected", "issue_template.created", "feedback.submitted"])
      expect(types).not.toContain(hidden);
    // O Admin vê tudo isso.
    const everything = (await all({}, "admin")).map((event) => event.eventType);
    for (const type of ["integration.connected", "issue_template.created", "feedback.submitted"])
      expect(everything).toContain(type);
  });

  it("fora do escopo: projeto de outro → 404; tarefa de outro projeto → lista vazia", async () => {
    const res = await list({ projectId: f.projectId }, "leadCrm");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
    expect((await ok(list({ issueKey: a.externalKey }, "leadCrm"))).meta.total).toBe(0);
    expect((await ok(list({ projectId: f.tenant.projects.CRM! }, "leadCrm"))).meta.total).toBe(2);
  });

  it("um tenant não vê os eventos do outro", async () => {
    const mine = await all();
    expect(mine.map((event) => event.id)).not.toContain(foreignEventId);
    const theirs = await call<ListBody>(t.baseUrl, "GET", "/audit-events", {
      token: other.users.auditor!.token,
    });
    expect(theirs.body.data.map((event) => event.id)).toEqual([foreignEventId]);
    expect((await get(foreignEventId)).status).toBe(404);
  });
});

describe("GET /audit-events/actors — pessoas do filtro", () => {
  const actors = (as?: string) =>
    call<AuditActorList & Problem>(t.baseUrl, "GET", "/audit-events/actors", {
      ...(as ? { token: token(as) } : {}),
    });

  it("quem aparece na trilha, só com id, nome e se está ativa, em ordem alfabética", async () => {
    const res = await actors("auditor");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(auditActorListSchema.safeParse(res.body).error).toBeUndefined();
    const names = res.body.data.map((person) => person.name);
    expect(names).toEqual(expect.arrayContaining(["Dev", "Lead", "Po"]));
    expect(names).toEqual([...names].sort((x, y) => x.localeCompare(y, "pt-BR")));
    for (const person of res.body.data) {
      expect(Object.keys(person).sort()).toEqual(["active", "id", "name"]);
      expect(person.active).toBe(true);
    }
  });

  it("a pessoa desativada continua na lista, marcada e depois das ativas", async () => {
    const setStatus = (status: "active" | "deactivated") =>
      t.db.withTenant(f.tenant.id, (tx) => identityRepo.updateUser(tx, userId("dev"), { status }));
    await setStatus("deactivated");
    try {
      const people = (await ok(actors("auditor"))).data;
      expect(people.at(-1)).toEqual({ id: userId("dev"), name: "Dev", active: false });
      const active = people.filter((person) => person.active).map((person) => person.name);
      expect(active).toEqual(people.slice(0, -1).map((person) => person.name));
      expect(active).toEqual([...active].sort((x, y) => x.localeCompare(y, "pt-BR")));
      // Os eventos dela continuam filtráveis.
      expect((await all({ actorId: userId("dev") })).length).toBeGreaterThan(0);
    } finally {
      await setStatus("active");
    }
  });

  it("o id serve de filtro na lista", async () => {
    const dev = (await actors("auditor")).body.data.find((person) => person.name === "Dev")!;
    expect(dev.id).toBe(userId("dev"));
    const events = await all({ actorId: dev.id });
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect([event.actorId, event.onBehalfOf?.id]).toContain(dev.id);
  });

  it("Tech Lead só de um projeto: só quem aparece nos eventos que ele enxerga", async () => {
    const mine = (await ok(actors("leadCrm"))).data;
    const visible = await all({}, "leadCrm");
    const seen = new Set(visible.flatMap((event) => [event.actorId, event.onBehalfOf?.id]));
    expect(mine.length).toBeGreaterThan(0);
    for (const person of mine) expect(seen.has(person.id), person.name).toBe(true);
    // O Dev só agiu nas tarefas de outro projeto: o Auditor o vê, o Tech Lead do CRM não.
    const everyone = (await ok(actors("auditor"))).data.map((person) => person.id);
    expect(everyone).toContain(userId("dev"));
    expect(mine.map((person) => person.id)).not.toContain(userId("dev"));
  });

  it("PO e Developer recebem 403; sem credencial, 401", async () => {
    expect((await actors("po")).status).toBe(403);
    expect((await actors("dev")).status).toBe(403);
    expect((await actors()).status).toBe(401);
  });
});

describe("GET /audit-events/{eventId} — detalhe", () => {
  const eventOf = async (issue: IssueRow, eventType: string, pick: "first" | "last" = "last") => {
    const events = ofType(await all({ issueKey: issue.externalKey }), eventType);
    expect(events.length, eventType).toBeGreaterThan(0);
    return pick === "first" ? events[0]! : events.at(-1)!;
  };
  const detail = async (eventId: string, as = "auditor") => {
    const res = await get(eventId, as);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(auditEventDetailSchema.safeParse(res.body).error).toBeUndefined();
    // Pessoas só com id e nome (ADR-0019), em qualquer bloco do detalhe: o `safeParse` deixa passar campo a mais.
    expect(JSON.stringify(res.body)).not.toMatch(
      /"(email|lastLoginAt|issueTrackerAccountLinked)":/,
    );
    return res.body;
  };

  it("feedback recusado: o texto, a regra com versão e a explicação do conflito", async () => {
    const event = await eventOf(a, "feedback.submitted");
    const body = await detail(event.id);
    expect(body).toMatchObject({ id: event.id, eventType: "feedback.submitted", actorName: "Dev" });
    expect(body.issue).toEqual({ key: a.externalKey, externalUrl: a.externalUrl });
    expect(body.feedback).toMatchObject({
      id: rejectedFeedback.id,
      body: "logar o CPF do cliente para depurar",
      outcome: "overridden",
    });
    const conflict = body.feedback!.conflicts[0]!;
    expect(conflict).toMatchObject({
      source: "rule",
      ruleTitle: f.ruleTitle,
      ruleVersion: 1,
      explanation: ruleFinding(f).explanation,
    });
    expect(body.rules).toEqual([
      expect.objectContaining({
        ruleVersionId: f.ruleVersionId,
        title: f.ruleTitle,
        version: 1,
        severity: "blocker",
      }),
    ]);
    expect(body.rules[0]!.description).toMatch(/\S/);
    expect(body.override).toBeNull();
    expect(body.gateRun).toBeNull();
  });

  it("feedback recusado por um documento da base: o documento, a versão e a explicação", async () => {
    const event = await eventOf(b, "feedback.submitted");
    const body = await detail(event.id);
    expect(body.feedback).toMatchObject({
      id: documentFeedback.id,
      body: "enviar o CPF ao parceiro",
    });
    expect(body.feedback!.conflicts).toEqual([
      expect.objectContaining({
        source: "document",
        document: expect.objectContaining({ title: "politica-lgpd.pdf", version: 1 }),
        explanation: DOC_EXPLANATION,
      }),
    ]);
    expect(body.rules).toEqual([]);
  });

  it("override pedido e decidido: justificativa, explicação, quem pediu, quem decidiu e a nota", async () => {
    const requested = await detail((await eventOf(a, "override.requested")).id);
    expect(requested.override).toMatchObject({ id: override.id, requestedBy: { name: "Dev" } });
    const decided = await detail((await eventOf(a, "override.decided")).id);
    expect(decided.override).toMatchObject({
      id: override.id,
      status: "approved",
      justification: "exigência do cliente, aprovada pelo jurídico",
      explanation: ruleFinding(f).explanation,
      ruleTitle: f.ruleTitle,
      ruleVersion: 1,
      decidedBy: { name: "Lead" },
      note: "só neste caso",
    });
    expect(decided.feedback?.id).toBe(rejectedFeedback.id);
    expect(decided.rules.map((rule) => rule.title)).toEqual([f.ruleTitle]);
  });

  it("mudança de escopo decidida: situação, critérios, quem decidiu e a nota", async () => {
    const body = await detail((await eventOf(b, "scope_change.decided")).id);
    expect(body.scopeChange).toMatchObject({
      status: "rejected",
      decidedBy: { name: "Po" },
      note: "o e-mail continua",
    });
    expect(body.scopeChange!.affectedAcceptanceCriteria.length).toBeGreaterThan(0);
    expect(body.feedback?.body).toBe("não precisa mandar e-mail de confirmação");
  });

  it("gate registrado: o resumo e os achados, com o agente e quem o executou", async () => {
    const body = await detail((await eventOf(c, "gate.recorded")).id);
    expect(body).toMatchObject({
      actorType: "agent",
      actorId: "acceptance-verifier",
      onBehalfOf: { name: "Dev" },
      specVersion: 1,
    });
    expect(body.gateRun).toMatchObject({
      agent: "acceptance_verifier",
      result: "passed",
      summary: "Todos os critérios têm evidência.",
      commitSha: COMMIT,
    });
    expect(body.gateRun!.findings).toHaveLength(2);
    expect(body.feedback).toBeNull();
  });

  it("transição e evento sem tarefa: só o evento", async () => {
    const transition = await detail((await eventOf(a, "issue.transitioned", "first")).id);
    expect(transition).toMatchObject({
      rules: [],
      feedback: null,
      override: null,
      scopeChange: null,
      gateRun: null,
    });
    expect(transition.issue?.key).toBe(a.externalKey);
    const template = one(
      await all({ eventType: "issue_template.created" }),
      "issue_template.created",
    );
    expect((await detail(template.id)).issue).toBeNull();
    const rule = one(await all({ eventType: "rule.version_created" }), "rule.version_created");
    const ruleDetail = await detail(rule.id);
    expect(ruleDetail.rules).toHaveLength(1);
    expect(ruleDetail.citedRules).toHaveLength(1);
  });

  it("pessoas citadas no payload vêm com o nome; evento sem pessoa, lista vazia", async () => {
    const body = await detail((await eventOf(a, "override.decided")).id);
    // `requestedBy` (o dev) e `decidedBy` (o Tech Lead), sem repetir.
    expect(typeof body.payload.decidedBy).toBe("string");
    expect(body.people).toContainEqual({ id: body.payload.decidedBy, name: "Lead" });
    expect(body.people).toContainEqual({ id: body.payload.requestedBy, name: "Dev" });
    expect(new Set(body.people.map((person) => person.id)).size).toBe(body.people.length);
    const transition = await detail((await eventOf(a, "issue.transitioned", "first")).id);
    expect(transition.people).toEqual([]);
  });

  it("id fora do formato → 400; evento que não existe → 404", async () => {
    for (const id of ["abc", "0", "-3", "1.5"]) {
      const res = await get(id);
      expect(res.status, id).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    }
    // O maior id possível e os que passam dele (o formato aceita 19 dígitos): evento que não existe.
    for (const id of ["9223372036854775806", "9223372036854775808", "9999999999999999999"]) {
      const missing = await get(id);
      expect(missing.status, id).toBe(404);
      expect(missing.body).toMatchObject({
        code: "NOT_FOUND",
        message: AUDIT_MESSAGES.eventNotFound,
      });
    }
  });

  // Decisão de 2026-12-21: papel atribuído ou removido é evento de usuário, mesmo quando o papel é de um
  // projeto (o evento grava `project_id`).
  it("papel atribuído num projeto: só quem tem `audit.read` no tenant inteiro vê", async () => {
    const crm = f.tenant.projects.CRM!;
    const roleEvent = (eventType: "role.assigned" | "role.unassigned") =>
      t.db.withTenant(f.tenant.id, (tx) =>
        appendEvent(tx, {
          tenantId: f.tenant.id,
          eventType,
          actorType: "user",
          actorId: userId("admin"),
          projectId: crm,
          payload: { userId: userId("po"), roleKey: "developer", projectId: crm },
        }),
      );
    const assigned = await roleEvent("role.assigned");
    const unassigned = await roleEvent("role.unassigned");

    const mine = await all({ projectId: crm }, "leadCrm");
    expect(mine.length).toBeGreaterThan(0);
    for (const event of mine) expect(event.eventType).not.toMatch(/^role\./);
    expect(await all({ eventType: "role.assigned" }, "leadCrm")).toEqual([]);
    expect((await get(assigned, "leadCrm")).status).toBe(404);
    expect((await get(unassigned, "leadCrm")).status).toBe(404);

    const everything = (await all({ projectId: crm })).map((event) => event.id);
    expect(everything).toEqual(expect.arrayContaining([assigned, unassigned]));
    const shown = await detail(assigned);
    expect(shown.people).toEqual([{ id: userId("po"), name: "Po" }]);
  });

  it("o escopo vale no detalhe: evento de outro projeto ou do tenant → 404", async () => {
    const feedback = await eventOf(a, "feedback.submitted");
    expect((await get(feedback.id, "leadCrm")).status).toBe(404);
    const template = one(
      await all({ eventType: "issue_template.created" }),
      "issue_template.created",
    );
    expect((await get(template.id, "leadCrm")).status).toBe(404);
    expect((await get(legacyCrmEventId, "leadCrm")).status).toBe(200);
    const rule = one(await all({ eventType: "rule.version_created" }), "rule.version_created");
    expect((await get(rule.id, "leadCrm")).status).toBe(200);
  });
});
