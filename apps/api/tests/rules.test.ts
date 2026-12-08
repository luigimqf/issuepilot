// T16 a T19: API das regras (RF-009, feature 005). A fila da checagem de consistência é a fake dos helpers.
import {
  RULE_MESSAGES,
  ruleListSchema,
  ruleSchema,
  ruleVersionListSchema,
  type Rule,
} from "@issue-pilot/contracts";
import { consistencyFindingsRepo, repositoriesRepo, rulesRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  seedDocumentVersion,
  seedTenant,
  type SeededTenant,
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
      po: { roles: [{ roleKey: "po" }] },
      lead: { roles: [{ roleKey: "tech_lead" }] },
      leadPag: { roles: [{ roleKey: "tech_lead", project: "Pagamentos" }] },
      dev: { roles: [{ roleKey: "developer" }] },
      devPag: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
      auditor: { roles: [{ roleKey: "auditor" }] },
    },
  });

const NO_PII = "Nunca registrar dados pessoais em logs";
const CPF = "Logs devem incluir o CPF para rastreio";

const rule = (extra: Record<string, unknown> = {}) => ({
  title: NO_PII,
  description: "Logs não podem conter CPF, e-mail ou telefone.",
  category: "compliance",
  severity: "blocker",
  scopeType: "tenant",
  ...extra,
});

const token = (tenant: SeededTenant, user: string) => tenant.users[user]!.token;

const post = (tenant: SeededTenant, body: unknown, user = "lead") =>
  call(t.baseUrl, "POST", "/rules", { token: token(tenant, user), body });
const patch = (tenant: SeededTenant, id: string, body: unknown, user = "lead") =>
  call(t.baseUrl, "PATCH", `/rules/${id}`, { token: token(tenant, user), body });
const decide = (tenant: SeededTenant, id: string, action: string, user = "lead") =>
  call(t.baseUrl, "POST", `/rules/${id}/decision`, {
    token: token(tenant, user),
    body: { action },
  });
const get = (tenant: SeededTenant, id: string, user = "lead") =>
  call(t.baseUrl, "GET", `/rules/${id}`, { token: token(tenant, user) });

async function created(tenant: SeededTenant, body: unknown = rule(), user = "lead"): Promise<Rule> {
  const res = await post(tenant, body, user);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return ruleSchema.parse(res.body);
}

async function fetched(tenant: SeededTenant, id: string, user = "lead"): Promise<Rule> {
  const res = await get(tenant, id, user);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return ruleSchema.parse(res.body);
}

async function listed(tenant: SeededTenant, query = "", user = "lead") {
  const res = await call(t.baseUrl, "GET", `/rules${query}`, { token: token(tenant, user) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const body = ruleListSchema.parse(res.body);
  return { rules: body.data!, meta: body.meta! };
}

async function versions(tenant: SeededTenant, id: string, user = "lead") {
  const res = await call(t.baseUrl, "GET", `/rules/${id}/versions`, {
    token: token(tenant, user),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return ruleVersionListSchema.parse(res.body).data!;
}

async function repository(
  tenant: SeededTenant,
  project: string,
  fullName: string,
): Promise<string> {
  const id = uuidv7();
  await t.db.withTenant(tenant.id, (tx) =>
    repositoriesRepo.insertRepository(tx, {
      id,
      tenantId: tenant.id,
      projectId: tenant.projects[project]!,
      provider: "github",
      externalId: uuidv7(),
      fullName,
      defaultBranch: "main",
    }),
  );
  return id;
}

/** Regra sugerida pela IA a partir de um documento, como o worker grava (feature 006). */
async function suggested(
  tenant: SeededTenant,
  extra: { scopeType?: "tenant" | "project"; scopeId?: string | null; title?: string } = {},
) {
  const source = await seedDocumentVersion(t.db, tenant);
  const sourceDocumentVersionId = source.versionId;
  const row = await t.db.withTenant(tenant.id, (tx) =>
    rulesRepo.insertSuggestedRule(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: tenant.id,
      scopeType: extra.scopeType ?? "tenant",
      scopeId: extra.scopeId ?? null,
      title: extra.title ?? "Dados pessoais só com base legal",
      description: "Sugerida a partir da política de LGPD.",
      category: "compliance",
      severity: "blocker",
      sourceDocumentVersionId,
    }),
  );
  return { id: row.id, sourceDocumentVersionId, documentId: source.documentId };
}

/** Achado de consistência aberto entre as versões atuais de duas regras (o que o worker grava). */
async function finding(
  tenant: SeededTenant,
  a: Rule,
  b: Rule,
  explanation = "Uma exige o CPF; a outra proíbe.",
) {
  await t.db.withTenant(tenant.id, (tx) =>
    consistencyFindingsRepo.insertFinding(tx, {
      id: uuidv7(),
      tenantId: tenant.id,
      kind: "rule_rule",
      ruleVersionIds: [a.currentVersionId, b.currentVersionId],
      explanation,
    }),
  );
}

const projectRule = (tenant: SeededTenant, project: string, extra: Record<string, unknown> = {}) =>
  rule({ scopeType: "project", scopeId: tenant.projects[project], ...extra });

describe("POST /rules", () => {
  it("cria a regra ativa na versão 1, grava rule.version_created e enfileira a checagem", async () => {
    const tenant = await newTenant();
    const made = await created(tenant);
    expect(made).toMatchObject({
      status: "active",
      scopeType: "tenant",
      scopeId: null,
      scopeName: null,
      currentVersion: 1,
      title: NO_PII,
      category: "compliance",
      severity: "blocker",
      sourceDocumentVersionId: null,
      approvedBy: null,
      approvedByName: null,
      approvedAt: null,
      conflicts: [],
    });
    const events = await eventsOf(t.db, tenant.id, "rule.version_created");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: "user",
      actorId: tenant.users.lead!.id,
      projectId: null,
      ruleVersionIds: [made.currentVersionId],
    });
    expect(events[0]!.payload).toMatchObject({ ruleId: made.id, version: 1, scopeType: "tenant" });
    expect(JSON.stringify(events[0]!.payload)).not.toContain("dados pessoais");
    expect(t.ruleQueue.forRule(made.id)).toEqual([
      { tenantId: tenant.id, ruleId: made.id, version: 1 },
    ]);
  });

  it("apara título e descrição", async () => {
    const tenant = await newTenant();
    const made = await created(tenant, rule({ title: `  ${NO_PII} `, description: " Sem CPF. " }));
    expect(made).toMatchObject({ title: NO_PII, description: "Sem CPF." });
  });

  it("regra de projeto e de repositório: escopo com nome e evento com o projeto", async () => {
    const tenant = await newTenant();
    const pagamentos = tenant.projects.Pagamentos!;
    const web = await repository(tenant, "Pagamentos", "acme/web");
    const ofProject = await created(tenant, projectRule(tenant, "Pagamentos"));
    const ofRepo = await created(
      tenant,
      rule({ scopeType: "repository", scopeId: web, title: "Outra" }),
    );
    expect(ofProject).toMatchObject({
      scopeType: "project",
      scopeId: pagamentos,
      scopeName: "Pagamentos",
    });
    expect(ofRepo).toMatchObject({ scopeType: "repository", scopeId: web, scopeName: "acme/web" });
    const events = await eventsOf(t.db, tenant.id, "rule.version_created");
    expect(events.map((e) => e.projectId)).toEqual([pagamentos, pagamentos]);
  });

  it("validações com os textos da spec", async () => {
    const tenant = await newTenant();
    expect(await post(tenant, rule({ title: "" }))).toMatchObject({
      status: 400,
      body: { code: "VALIDATION_ERROR", message: RULE_MESSAGES.noTitle },
    });
    expect(await post(tenant, rule({ description: "  " }))).toMatchObject({
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        details: [{ field: "description", message: RULE_MESSAGES.noDescription }],
      },
    });
    expect(await post(tenant, rule({ scopeType: "project" }))).toMatchObject({
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        message: RULE_MESSAGES.noProject,
        details: [{ field: "scopeId", message: RULE_MESSAGES.noProject }],
      },
    });
    expect(await post(tenant, rule({ scopeType: "repository" }))).toMatchObject({
      status: 400,
      body: { message: RULE_MESSAGES.noRepository },
    });
    expect(await post(tenant, rule({ title: "ab" }))).toMatchObject({
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        details: [{ field: "title", message: RULE_MESSAGES.titleTooShort }],
      },
    });
    expect(await post(tenant, rule({ scopeType: "tenant", scopeId: uuidv7() }))).toMatchObject({
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        details: [{ field: "scopeId", message: RULE_MESSAGES.tenantScopeWithTarget }],
      },
    });
    expect((await post(tenant, rule({ severity: "critical" }))).status).toBe(400);
    expect((await listed(tenant)).rules).toEqual([]);
    expect(t.ruleQueue.jobs.filter((job) => job.tenantId === tenant.id)).toEqual([]);
  });

  it("projeto ou repositório inexistente, de outro tenant ou sem acesso → 404", async () => {
    const tenant = await newTenant();
    const other = await newTenant();
    const otherRepo = await repository(other, "Pagamentos", "globex/api");
    const crmRepo = await repository(tenant, "CRM", "acme/crm");
    const notFound = { status: 404, body: { code: "NOT_FOUND" } };
    expect(await post(tenant, rule({ scopeType: "project", scopeId: uuidv7() }))).toMatchObject(
      notFound,
    );
    expect(
      await post(tenant, rule({ scopeType: "project", scopeId: other.projects.Pagamentos })),
    ).toMatchObject(notFound);
    expect(await post(tenant, rule({ scopeType: "repository", scopeId: otherRepo }))).toMatchObject(
      notFound,
    );
    // Tech Lead restrito a Pagamentos não enxerga o CRM.
    expect(await post(tenant, projectRule(tenant, "CRM"), "leadPag")).toMatchObject(notFound);
    expect(
      await post(tenant, rule({ scopeType: "repository", scopeId: crmRepo }), "leadPag"),
    ).toMatchObject(notFound);
  });

  it("projeto arquivado é aceito", async () => {
    const tenant = await newTenant();
    const archived = await call(t.baseUrl, "PATCH", `/projects/${tenant.projects.CRM}`, {
      token: token(tenant, "admin"),
      body: { name: "CRM", archived: true },
    });
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    const made = await created(tenant, projectRule(tenant, "CRM"));
    expect(made.scopeName).toBe("CRM");
  });

  it("PO, Developer e Auditor → 403 FORBIDDEN, antes da validação do corpo", async () => {
    const tenant = await newTenant();
    const forbidden = { status: 403, body: { code: "FORBIDDEN" } };
    for (const user of ["po", "dev", "devPag", "auditor"]) {
      expect(await post(tenant, rule(), user)).toMatchObject(forbidden);
      expect(await post(tenant, {}, user)).toMatchObject(forbidden);
    }
  });

  it("Tenant Admin cria; Tech Lead restrito cria no próprio projeto e no repositório dele, não no tenant", async () => {
    const tenant = await newTenant();
    const web = await repository(tenant, "Pagamentos", "acme/web");
    await created(tenant, rule(), "admin");
    await created(tenant, projectRule(tenant, "Pagamentos"), "leadPag");
    await created(tenant, rule({ scopeType: "repository", scopeId: web }), "leadPag");
    expect(await post(tenant, rule(), "leadPag")).toMatchObject({
      status: 403,
      body: { code: "FORBIDDEN" },
    });
  });
});

describe("GET /rules, GET /rules/{id} e versões", () => {
  it("filtros, paginação e ordem por título", async () => {
    const tenant = await newTenant();
    const a = await created(tenant, rule({ title: "A blocker de compliance" }));
    const b = await created(
      tenant,
      rule({ title: "B aviso de arquitetura", severity: "warning", category: "architecture" }),
    );
    const c = await created(
      tenant,
      rule({ title: "C informativa de código", severity: "info", category: "code" }),
    );
    const s = await suggested(tenant, { title: "D sugerida" });
    const ids = async (query: string) => (await listed(tenant, query)).rules.map((r) => r.id);

    expect(await ids("")).toEqual([a.id, b.id, c.id, s.id]);
    expect(await ids("?status=active")).toEqual([a.id, b.id, c.id]);
    const onlySuggested = await listed(tenant, "?status=suggested");
    expect(onlySuggested.rules.map((r) => r.id)).toEqual([s.id]);
    expect(onlySuggested.meta.total).toBe(1);
    expect(await ids("?severity=warning")).toEqual([b.id]);
    expect(await ids("?category=code")).toEqual([c.id]);
    expect(await ids("?status=active&severity=blocker&category=compliance")).toEqual([a.id]);

    const page = await listed(tenant, "?page=2&pageSize=3");
    expect(page.rules.map((r) => r.id)).toEqual([s.id]);
    expect(page.meta).toEqual({ page: 2, pageSize: 3, total: 4 });

    const bad = await call(t.baseUrl, "GET", "/rules?status=open", {
      token: token(tenant, "lead"),
    });
    expect(bad).toMatchObject({ status: 400, body: { code: "VALIDATION_ERROR" } });
  });

  it("qualquer usuário lê as regras de tenant; as de projeto e repositório, só quem enxerga o projeto", async () => {
    const tenant = await newTenant();
    const web = await repository(tenant, "Pagamentos", "acme/web");
    const crmRepo = await repository(tenant, "CRM", "acme/crm");
    const ofTenant = await created(tenant, rule({ title: "A tenant" }));
    const ofPag = await created(
      tenant,
      projectRule(tenant, "Pagamentos", { title: "B Pagamentos" }),
    );
    const ofWeb = await created(
      tenant,
      rule({ title: "C acme/web", scopeType: "repository", scopeId: web }),
    );
    const ofCrm = await created(tenant, projectRule(tenant, "CRM", { title: "D CRM" }));
    const ofCrmRepo = await created(
      tenant,
      rule({ title: "E acme/crm", scopeType: "repository", scopeId: crmRepo }),
    );
    const all = [ofTenant.id, ofPag.id, ofWeb.id, ofCrm.id, ofCrmRepo.id];

    for (const user of ["admin", "lead", "po", "dev", "auditor"]) {
      expect((await listed(tenant, "", user)).rules.map((r) => r.id)).toEqual(all);
    }
    for (const user of ["leadPag", "devPag"]) {
      const visible = await listed(tenant, "", user);
      expect(visible.rules.map((r) => r.id)).toEqual([ofTenant.id, ofPag.id, ofWeb.id]);
      expect(visible.meta.total).toBe(3);
      expect((await fetched(tenant, ofWeb.id, user)).id).toBe(ofWeb.id);
      expect(await get(tenant, ofCrm.id, user)).toMatchObject({
        status: 404,
        body: { code: "NOT_FOUND" },
      });
      expect((await get(tenant, ofCrmRepo.id, user)).status).toBe(404);
      const hidden = await call(t.baseUrl, "GET", `/rules/${ofCrm.id}/versions`, {
        token: token(tenant, user),
      });
      expect(hidden.status).toBe(404);
    }
  });

  it("regra de outro tenant, id inexistente e id inválido → 404", async () => {
    const tenant = await newTenant();
    const other = await newTenant();
    const theirs = await created(other);
    expect((await get(tenant, theirs.id)).status).toBe(404);
    expect((await get(tenant, uuidv7())).status).toBe(404);
    // Id que não é uuid: 404, como nas outras rotas (uuidParam).
    expect((await get(tenant, "abc")).status).toBe(404);
    expect((await listed(tenant)).rules).toEqual([]);
  });

  it("histórico: versões da mais nova para a mais antiga, com autor e data", async () => {
    const tenant = await newTenant();
    const made = await created(tenant);
    const edited = await patch(tenant, made.id, rule({ severity: "warning" }), "admin");
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const history = await versions(tenant, made.id, "dev");
    expect(history.map((v) => [v.version, v.severity, v.createdByName])).toEqual([
      [2, "warning", "Admin"],
      [1, "blocker", "Lead"],
    ]);
    expect(history[0]).toMatchObject({ ruleId: made.id, createdBy: tenant.users.admin!.id });
    expect(Date.parse(history[0]!.createdAt)).not.toBeNaN();
  });
});

describe("PATCH /rules/{id}", () => {
  it("mudança cria a versão 2, grava o evento, enfileira e resolve os achados abertos da regra", async () => {
    const tenant = await newTenant();
    const noPii = await created(tenant);
    const cpf = await created(tenant, rule({ title: CPF }));
    await finding(tenant, noPii, cpf);
    expect((await fetched(tenant, noPii.id)).conflicts).toHaveLength(1);

    const res = await patch(tenant, noPii.id, rule({ severity: "warning" }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const updated = ruleSchema.parse(res.body);
    expect(updated).toMatchObject({
      currentVersion: 2,
      severity: "warning",
      status: "active",
      conflicts: [],
    });
    expect(updated.currentVersionId).not.toBe(noPii.currentVersionId);
    expect((await fetched(tenant, cpf.id)).conflicts).toEqual([]);

    const events = await eventsOf(t.db, tenant.id, "rule.version_created");
    const last = events.at(-1)!;
    expect(last.ruleVersionIds).toEqual([updated.currentVersionId]);
    expect(last.payload).toMatchObject({
      ruleId: noPii.id,
      version: 2,
      changedFields: ["severity"],
    });
    expect(t.ruleQueue.forRule(noPii.id).map((job) => job.version)).toEqual([1, 2]);
  });

  it("sem mudança: 200, sem versão, sem evento e sem job", async () => {
    const tenant = await newTenant();
    const made = await created(tenant);
    const res = await patch(tenant, made.id, rule({ title: `  ${NO_PII}  ` }));
    expect(res.status).toBe(200);
    expect(ruleSchema.parse(res.body)).toMatchObject({
      currentVersion: 1,
      currentVersionId: made.currentVersionId,
    });
    expect(await versions(tenant, made.id)).toHaveLength(1);
    expect(await eventsOf(t.db, tenant.id, "rule.version_created")).toHaveLength(1);
    expect(t.ruleQueue.forRule(made.id)).toHaveLength(1);
  });

  it("escopo não muda: scopeType ou scopeId diferente do gravado → 400", async () => {
    const tenant = await newTenant();
    const ofTenant = await created(tenant);
    const ofProject = await created(tenant, projectRule(tenant, "Pagamentos"));
    expect(await patch(tenant, ofTenant.id, projectRule(tenant, "Pagamentos"))).toMatchObject({
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        message: RULE_MESSAGES.immutableScope,
        details: [{ field: "scopeType" }],
      },
    });
    expect(await patch(tenant, ofProject.id, projectRule(tenant, "CRM"))).toMatchObject({
      status: 400,
      body: { details: [{ field: "scopeId" }] },
    });
    expect((await fetched(tenant, ofProject.id)).currentVersion).toBe(1);
  });

  it("só regra ativa é editada: sugerida, recusada e arquivada → 409", async () => {
    const tenant = await newTenant();
    const s = await suggested(tenant);
    const rejected = await suggested(tenant, { title: "Recusada" });
    await decide(tenant, rejected.id, "reject");
    const archived = await created(tenant);
    await decide(tenant, archived.id, "archive");
    for (const id of [s.id, rejected.id, archived.id]) {
      expect(await patch(tenant, id, rule({ severity: "info" }))).toMatchObject({
        status: 409,
        body: { code: "CONFLICT", message: RULE_MESSAGES.notEditable },
      });
    }
  });

  it("duas edições simultâneas geram as versões 2 e 3", async () => {
    const tenant = await newTenant();
    const made = await created(tenant);
    const results = await Promise.all([
      patch(tenant, made.id, rule({ severity: "warning" })),
      patch(tenant, made.id, rule({ severity: "info" }), "admin"),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect((await versions(tenant, made.id)).map((v) => v.version)).toEqual([3, 2, 1]);
  });

  it("permissão pelo escopo gravado; validação e 404", async () => {
    const tenant = await newTenant();
    const ofTenant = await created(tenant);
    const ofPag = await created(tenant, projectRule(tenant, "Pagamentos"));
    const ofCrm = await created(tenant, projectRule(tenant, "CRM"));
    const pagBody = projectRule(tenant, "Pagamentos", { severity: "info" });
    expect((await patch(tenant, ofPag.id, pagBody, "leadPag")).status).toBe(200);
    expect(await patch(tenant, ofTenant.id, rule({ severity: "info" }), "leadPag")).toMatchObject({
      status: 403,
      body: { code: "FORBIDDEN" },
    });
    expect((await patch(tenant, ofCrm.id, rule(), "leadPag")).status).toBe(404);
    expect((await patch(tenant, ofTenant.id, rule(), "po")).status).toBe(403);
    expect((await patch(tenant, ofTenant.id, rule({ title: "" }))).status).toBe(400);
    expect((await patch(tenant, uuidv7(), rule())).status).toBe(404);
  });
});

describe("POST /rules/{id}/decision", () => {
  it("approve: ativa, com aprovador, data e documento de origem; evento e job", async () => {
    const tenant = await newTenant();
    const s = await suggested(tenant);
    const res = await decide(tenant, s.id, "approve");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const approved = ruleSchema.parse(res.body);
    expect(approved).toMatchObject({
      status: "active",
      currentVersion: 1,
      approvedBy: tenant.users.lead!.id,
      approvedByName: "Lead",
      sourceDocumentVersionId: s.sourceDocumentVersionId,
      // Feature 006: documento e versão de origem, resolvidos.
      sourceDocument: { documentId: s.documentId, title: "politica-lgpd.pdf", version: 1 },
    });
    expect(Date.parse(approved.approvedAt!)).not.toBeNaN();
    const events = await eventsOf(t.db, tenant.id, "rule.approved");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: tenant.users.lead!.id,
      ruleVersionIds: [approved.currentVersionId],
    });
    expect(events[0]!.payload).toMatchObject({
      ruleId: s.id,
      status: "active",
      sourceDocumentVersionId: s.sourceDocumentVersionId,
    });
    expect(t.ruleQueue.forRule(s.id)).toEqual([{ tenantId: tenant.id, ruleId: s.id, version: 1 }]);
    // Aprovar não cria versão.
    expect(await versions(tenant, s.id)).toHaveLength(1);
    expect(await eventsOf(t.db, tenant.id, "rule.version_created")).toEqual([]);
  });

  it("reject: recusada, com evento e sem job; não entra nas efetivas", async () => {
    const tenant = await newTenant();
    const repo = await repository(tenant, "Pagamentos", "acme/payments");
    const s = await suggested(tenant);
    const res = await decide(tenant, s.id, "reject", "admin");
    expect(res.status).toBe(200);
    expect(ruleSchema.parse(res.body)).toMatchObject({ status: "rejected", approvedBy: null });
    expect(await eventsOf(t.db, tenant.id, "rule.rejected")).toHaveLength(1);
    expect(t.ruleQueue.forRule(s.id)).toEqual([]);
    expect((await listed(tenant, `?effectiveForRepositoryId=${repo}`)).rules).toEqual([]);
  });

  it("archive: arquivada, com evento, achados resolvidos e versões consultáveis", async () => {
    const tenant = await newTenant();
    const noPii = await created(tenant);
    const cpf = await created(tenant, rule({ title: CPF }));
    await finding(tenant, noPii, cpf);
    const res = await decide(tenant, noPii.id, "archive");
    expect(res.status).toBe(200);
    expect(ruleSchema.parse(res.body)).toMatchObject({ status: "archived", conflicts: [] });
    expect((await fetched(tenant, cpf.id)).conflicts).toEqual([]);
    const events = await eventsOf(t.db, tenant.id, "rule.archived");
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({ ruleId: noPii.id, reason: "manual" });
    expect(await versions(tenant, noPii.id)).toHaveLength(1);
    expect(t.ruleQueue.forRule(noPii.id)).toHaveLength(1);
  });

  it("cada ação fora do status esperado → 409 CONFLICT, com o texto da ação", async () => {
    const tenant = await newTenant();
    const active = await created(tenant);
    const s = await suggested(tenant);
    const conflict = (action: "approve" | "reject" | "archive") => ({
      status: 409,
      body: { code: "CONFLICT", message: RULE_MESSAGES.cannotDecide[action] },
    });
    expect(await decide(tenant, active.id, "approve")).toMatchObject(conflict("approve"));
    expect(await decide(tenant, active.id, "reject")).toMatchObject(conflict("reject"));
    expect(await decide(tenant, s.id, "archive")).toMatchObject(conflict("archive"));
    await decide(tenant, active.id, "archive");
    await decide(tenant, s.id, "reject");
    for (const id of [active.id, s.id]) {
      for (const action of ["approve", "reject", "archive"] as const) {
        expect(await decide(tenant, id, action)).toMatchObject(conflict(action));
      }
    }
  });

  it("duas aprovações simultâneas: uma vence, um só evento", async () => {
    const tenant = await newTenant();
    const s = await suggested(tenant);
    const results = await Promise.all([
      decide(tenant, s.id, "approve"),
      decide(tenant, s.id, "approve", "admin"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    // Quem perde vê "já decidida" (corrida na gravação) ou "só sugeridas" (leu depois do commit da outra).
    const loser = results.find((r) => r.status === 409)!;
    expect([RULE_MESSAGES.alreadyDecided, RULE_MESSAGES.cannotDecide.approve]).toContain(
      (loser.body as { message: string }).message,
    );
    expect(await eventsOf(t.db, tenant.id, "rule.approved")).toHaveLength(1);
  });

  it("permissão pelo escopo gravado; ação inválida → 400; 404", async () => {
    const tenant = await newTenant();
    const ofTenant = await suggested(tenant);
    const ofPag = await suggested(tenant, {
      scopeType: "project",
      scopeId: tenant.projects.Pagamentos,
    });
    const ofCrm = await suggested(tenant, { scopeType: "project", scopeId: tenant.projects.CRM });
    expect(await decide(tenant, ofTenant.id, "approve", "leadPag")).toMatchObject({
      status: 403,
      body: { code: "FORBIDDEN" },
    });
    expect((await decide(tenant, ofCrm.id, "approve", "leadPag")).status).toBe(404);
    expect((await decide(tenant, ofPag.id, "approve", "leadPag")).status).toBe(200);
    expect((await decide(tenant, ofTenant.id, "approve", "po")).status).toBe(403);
    expect((await decide(tenant, ofTenant.id, "delete")).status).toBe(400);
    expect((await decide(tenant, uuidv7(), "approve")).status).toBe(404);
  });
});

describe("GET /rules?effectiveForRepositoryId=", () => {
  it("regras de tenant, do projeto e do repositório; sem as de outro repositório ou status", async () => {
    const tenant = await newTenant();
    const payments = await repository(tenant, "Pagamentos", "acme/payments");
    const web = await repository(tenant, "Pagamentos", "acme/web");
    const ofTenant = await created(tenant, rule({ title: "A tenant" }));
    const ofPag = await created(
      tenant,
      projectRule(tenant, "Pagamentos", { title: "B Pagamentos" }),
    );
    const ofWeb = await created(
      tenant,
      rule({ title: "C acme/web", scopeType: "repository", scopeId: web }),
    );
    await created(tenant, projectRule(tenant, "CRM", { title: "D CRM" }));
    const archived = await created(tenant, rule({ title: "E arquivada" }));
    await decide(tenant, archived.id, "archive");
    const rejected = await suggested(tenant, { title: "F recusada" });
    await decide(tenant, rejected.id, "reject");
    await suggested(tenant, { title: "G sugerida" });
    const effective = async (query: string, user = "lead") =>
      (await listed(tenant, `?effectiveForRepositoryId=${query}`, user)).rules.map((r) => r.id);

    const ofPayments = await listed(tenant, `?effectiveForRepositoryId=${payments}`);
    expect(ofPayments.rules.map((r) => r.id)).toEqual([ofTenant.id, ofPag.id]);
    expect(ofPayments.meta.total).toBe(2);
    expect(await effective(`${web}&status=active`)).toEqual([ofTenant.id, ofPag.id, ofWeb.id]);
    // Developer com acesso ao projeto lê (MCP get_rules).
    expect(await effective(payments, "devPag")).toEqual([ofTenant.id, ofPag.id]);
    // Filtros de severidade e categoria valem também nas efetivas.
    expect(await effective(`${web}&severity=info`)).toEqual([]);
  });

  it("status diferente de active → 400; repositório inexistente, de outro tenant ou sem acesso → 404", async () => {
    const tenant = await newTenant();
    const other = await newTenant();
    const crmRepo = await repository(tenant, "CRM", "acme/crm");
    const otherRepo = await repository(other, "Pagamentos", "globex/api");
    const query = (q: string, user = "lead") =>
      call(t.baseUrl, "GET", `/rules?effectiveForRepositoryId=${q}`, {
        token: token(tenant, user),
      });
    expect(await query(`${crmRepo}&status=archived`)).toMatchObject({
      status: 400,
      body: { code: "VALIDATION_ERROR", message: RULE_MESSAGES.effectiveOnlyActive },
    });
    expect((await query(uuidv7())).status).toBe(404);
    expect((await query(otherRepo)).status).toBe(404);
    expect(await query(crmRepo, "devPag")).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND" },
    });
    expect((await query("abc")).status).toBe(400);
  });
});

describe("avisos de conflito (Rule.conflicts)", () => {
  it("as duas regras do achado trazem título, versão citada e explicação", async () => {
    const tenant = await newTenant();
    const noPii = await created(tenant);
    const cpf = await created(tenant, rule({ title: CPF }));
    await finding(tenant, noPii, cpf, "Uma exige o CPF nos logs; a outra proíbe dados pessoais.");
    const { rules } = await listed(tenant);
    const byId = new Map(rules.map((r) => [r.id, r]));
    expect(byId.get(noPii.id)!.conflicts).toEqual([
      {
        findingId: expect.any(String),
        ruleId: cpf.id,
        ruleTitle: CPF,
        ruleVersion: 1,
        explanation: "Uma exige o CPF nos logs; a outra proíbe dados pessoais.",
        createdAt: expect.any(String),
      },
    ]);
    expect(byId.get(cpf.id)!.conflicts).toMatchObject([
      { ruleId: noPii.id, ruleTitle: NO_PII, ruleVersion: 1 },
    ]);
    const warning = byId.get(noPii.id)!.conflicts[0]!;
    expect(RULE_MESSAGES.conflictWarning(warning.ruleTitle, warning.ruleVersion)).toBe(
      `Possível conflito com a regra ${CPF} (v1).`,
    );
  });

  it("aviso cuja outra regra o usuário não pode ler não aparece", async () => {
    const tenant = await newTenant();
    const ofTenant = await created(tenant);
    const ofCrm = await created(tenant, projectRule(tenant, "CRM", { title: CPF }));
    await finding(tenant, ofTenant, ofCrm);
    expect((await fetched(tenant, ofTenant.id, "lead")).conflicts).toHaveLength(1);
    expect((await fetched(tenant, ofTenant.id, "devPag")).conflicts).toEqual([]);
    const visible = await listed(tenant, "", "leadPag");
    expect(visible.rules.find((r) => r.id === ofTenant.id)!.conflicts).toEqual([]);
  });
});
