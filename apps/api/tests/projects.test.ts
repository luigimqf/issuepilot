// T13/T14: API de projetos (RF-004).
import { PROJECT_MESSAGES, projectListSchema, projectSchema } from "@issue-pilot/contracts";
import { integrationsRepo } from "@issue-pilot/db";
import { IntegrationError, type IssueTrackerProvider } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  oauthCallback,
  seedTenant,
  startOAuth,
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
      dev: { roles: [{ roleKey: "developer" }] },
      devPag: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
      leadPag: { roles: [{ roleKey: "tech_lead", project: "Pagamentos" }] },
    },
  });

const create = (tenant: SeededTenant, body: unknown, token = tenant.users.admin!.token) =>
  call(t.baseUrl, "POST", "/projects", { token, body });

const patch = (
  tenant: SeededTenant,
  projectId: string,
  body: unknown,
  token = tenant.users.admin!.token,
) => call(t.baseUrl, "PATCH", `/projects/${projectId}`, { token, body });

const list = async (tenant: SeededTenant, token: string, query = "") => {
  const res = await call(t.baseUrl, "GET", `/projects${query}`, { token });
  expect(res.status).toBe(200);
  return projectListSchema.parse(res.body);
};

describe("POST /projects", () => {
  it("cria com nome e chave e grava project.created", async () => {
    const tenant = await newTenant();
    const res = await create(tenant, { name: "Checkout", issueTrackerProjectKey: "CHK" });
    expect(res.status).toBe(201);
    const project = projectSchema.parse(res.body);
    expect(project).toMatchObject({
      name: "Checkout",
      issueTrackerProjectKey: "CHK",
      archived: false,
      repositories: [],
    });
    const events = await eventsOf(t.db, tenant.id, "project.created");
    expect(events.map((e) => e.payload)).toContainEqual(
      expect.objectContaining({ projectId: project.id }),
    );
    expect(events[0]!.actorId).toBe(tenant.users.admin!.id);
    // Feature 015: o projeto vai também na coluna (a auditoria filtra o escopo por ela).
    expect(events.map((e) => e.projectId)).toContain(project.id);
  });

  it("nome sem diferença de espaços em volta; chave opcional", async () => {
    const tenant = await newTenant();
    const res = await create(tenant, { name: "  Backoffice  " });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "Backoffice", issueTrackerProjectKey: null });
  });

  it("nome duplicado → 409 com a mensagem da spec, inclusive contra arquivado", async () => {
    const tenant = await newTenant();
    expect(await create(tenant, { name: "Pagamentos" })).toMatchObject({
      status: 409,
      body: { code: "CONFLICT", message: PROJECT_MESSAGES.duplicateName },
    });
    await patch(tenant, tenant.projects.CRM!, { name: "CRM", archived: true });
    expect((await create(tenant, { name: "CRM" })).body).toMatchObject({
      message: PROJECT_MESSAGES.duplicateName,
    });
  });

  it("chave do Jira já usada → 409 citando o projeto, inclusive arquivado", async () => {
    const tenant = await newTenant();
    await patch(tenant, tenant.projects.Pagamentos!, {
      name: "Pagamentos",
      issueTrackerProjectKey: "PAG",
      archived: true,
    });
    expect(
      await create(tenant, { name: "Pagamentos 2", issueTrackerProjectKey: "PAG" }),
    ).toMatchObject({
      status: 409,
      body: { code: "CONFLICT", message: PROJECT_MESSAGES.duplicateKey("Pagamentos") },
    });
  });

  it("chave fora do padrão → 400", async () => {
    const tenant = await newTenant();
    expect((await create(tenant, { name: "X1", issueTrackerProjectKey: "pag" })).status).toBe(400);
  });

  it.each(["dev", "po", "leadPag"])("%s → 403 FORBIDDEN", async (label) => {
    const tenant = await newTenant();
    const res = await create(tenant, { name: "Novo" }, tenant.users[label]!.token);
    expect(res).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });
  });
});

describe("GET /projects", () => {
  it("Tenant Admin e Developer do tenant inteiro veem todos, em ordem de nome, com repositórios", async () => {
    const tenant = await newTenant();
    for (const label of ["admin", "dev"]) {
      const { data, meta } = await list(tenant, tenant.users[label]!.token);
      expect(data!.map((p) => p.name)).toEqual(["CRM", "Pagamentos"]);
      expect(data![0]!.repositories).toEqual([]);
      expect(meta).toMatchObject({ page: 1, total: 2 });
    }
  });

  it("Developer restrito vê só o projeto dele", async () => {
    const tenant = await newTenant();
    const { data } = await list(tenant, tenant.users.devPag!.token);
    expect(data!.map((p) => p.id)).toEqual([tenant.projects.Pagamentos]);
  });

  it("arquivados só com includeArchived=true", async () => {
    const tenant = await newTenant();
    await patch(tenant, tenant.projects.CRM!, { name: "CRM", archived: true });
    expect((await list(tenant, tenant.users.admin!.token)).data!.map((p) => p.name)).toEqual([
      "Pagamentos",
    ]);
    const all = await list(tenant, tenant.users.admin!.token, "?includeArchived=true");
    expect(all.data!.map((p) => [p.name, p.archived])).toEqual([
      ["CRM", true],
      ["Pagamentos", false],
    ]);
  });

  it("paginação", async () => {
    const tenant = await newTenant();
    const page2 = await list(tenant, tenant.users.admin!.token, "?page=2&pageSize=1");
    expect(page2.data!.map((p) => p.name)).toEqual(["Pagamentos"]);
    expect(page2.meta).toMatchObject({ page: 2, pageSize: 1, total: 2 });
  });
});

describe("GET /projects/{id}", () => {
  it("devolve o projeto; sem acesso, inexistente ou de outro tenant → 404", async () => {
    const tenant = await newTenant();
    const other = await newTenant();
    const ok = await call(t.baseUrl, "GET", `/projects/${tenant.projects.Pagamentos}`, {
      token: tenant.users.devPag!.token,
    });
    expect(ok.status).toBe(200);
    expect(projectSchema.parse(ok.body).name).toBe("Pagamentos");
    for (const [id, token] of [
      [tenant.projects.CRM!, tenant.users.devPag!.token],
      [uuidv7(), tenant.users.admin!.token],
      [other.projects.Pagamentos!, tenant.users.admin!.token],
    ] as const) {
      const res = await call(t.baseUrl, "GET", `/projects/${id}`, { token });
      expect(res).toMatchObject({ status: 404, body: { code: "NOT_FOUND" } });
    }
  });
});

describe("PATCH /projects/{id}", () => {
  it("renomeia e muda a chave: project.updated", async () => {
    const tenant = await newTenant();
    const id = tenant.projects.Pagamentos!;
    const res = await patch(tenant, id, { name: "Pagamentos BR", issueTrackerProjectKey: "PAG" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: "Pagamentos BR", issueTrackerProjectKey: "PAG" });
    const events = await eventsOf(t.db, tenant.id, "project.updated");
    expect(events.map((e) => e.payload)).toContainEqual(expect.objectContaining({ projectId: id }));
    expect(events.map((e) => e.projectId)).toEqual(events.map(() => id));
  });

  it("chave omitida não muda; null remove", async () => {
    const tenant = await newTenant();
    const id = tenant.projects.Pagamentos!;
    await patch(tenant, id, { name: "Pagamentos", issueTrackerProjectKey: "PAG" });
    expect((await patch(tenant, id, { name: "Pagamentos" })).body).toMatchObject({
      issueTrackerProjectKey: "PAG",
    });
    expect(
      (await patch(tenant, id, { name: "Pagamentos", issueTrackerProjectKey: null })).body,
    ).toMatchObject({ issueTrackerProjectKey: null });
  });

  it("arquivar e desarquivar: eventos próprios; repositórios continuam", async () => {
    const tenant = await newTenant();
    const id = tenant.projects.CRM!;
    expect((await patch(tenant, id, { name: "CRM", archived: true })).body).toMatchObject({
      archived: true,
    });
    expect((await patch(tenant, id, { name: "CRM", archived: false })).body).toMatchObject({
      archived: false,
    });
    const archived = await eventsOf(t.db, tenant.id, "project.archived");
    const unarchived = await eventsOf(t.db, tenant.id, "project.unarchived");
    expect(archived).toHaveLength(1);
    expect(unarchived).toHaveLength(1);
    expect([archived[0]!.projectId, unarchived[0]!.projectId]).toEqual([id, id]);
  });

  it("sem mudança: 200 sem evento", async () => {
    const tenant = await newTenant();
    expect((await patch(tenant, tenant.projects.CRM!, { name: "CRM" })).status).toBe(200);
    expect(await eventsOf(t.db, tenant.id, "project.updated")).toHaveLength(0);
  });

  it("nome ou chave de outro projeto → 409", async () => {
    const tenant = await newTenant();
    await patch(tenant, tenant.projects.CRM!, { name: "CRM", issueTrackerProjectKey: "CRM" });
    expect(await patch(tenant, tenant.projects.Pagamentos!, { name: "CRM" })).toMatchObject({
      status: 409,
      body: { message: PROJECT_MESSAGES.duplicateName },
    });
    expect(
      await patch(tenant, tenant.projects.Pagamentos!, {
        name: "Pagamentos",
        issueTrackerProjectKey: "CRM",
      }),
    ).toMatchObject({ status: 409, body: { message: PROJECT_MESSAGES.duplicateKey("CRM") } });
  });

  it("Tech Lead restrito edita o próprio projeto e recebe 404 no alheio", async () => {
    const tenant = await newTenant();
    const token = tenant.users.leadPag!.token;
    expect(
      (await patch(tenant, tenant.projects.Pagamentos!, { name: "Pagamentos 2" }, token)).status,
    ).toBe(200);
    expect(await patch(tenant, tenant.projects.CRM!, { name: "CRM 2" }, token)).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND" },
    });
  });

  it("Developer com acesso → 403; projeto de outro tenant → 404", async () => {
    const tenant = await newTenant();
    const other = await newTenant();
    expect(
      await patch(tenant, tenant.projects.Pagamentos!, { name: "X2" }, tenant.users.devPag!.token),
    ).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });
    expect((await patch(tenant, other.projects.Pagamentos!, { name: "X3" })).status).toBe(404);
  });
});

describe("Sincronização do webhook do Jira (T14)", () => {
  async function connectJira(tenant: SeededTenant) {
    const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, "jira");
    const back = await oauthCallback(
      t.baseUrl,
      "jira",
      { code: "fake-ok", state: started.state },
      started.cookie,
    );
    expect(back.status).toBe(302);
  }

  const jira = (tenant: SeededTenant) =>
    t.db.withTenant(
      tenant.id,
      async (tx) => (await integrationsRepo.findIntegrationByProvider(tx, "jira"))!,
    );

  it("acompanha criar com chave, mudar a chave, arquivar e desarquivar; renomear não refaz", async () => {
    const tenant = await newTenant();
    await connectJira(tenant);
    expect((await jira(tenant)).webhookJql).toBeNull();

    const created = await create(tenant, { name: "Checkout", issueTrackerProjectKey: "CHK" });
    expect(created.status).toBe(201);
    expect((await jira(tenant)).webhookJql).toBe("project IN (CHK)");
    const checkoutId = (created.body as { id: string }).id;

    await patch(tenant, tenant.projects.Pagamentos!, {
      name: "Pagamentos",
      issueTrackerProjectKey: "PAG",
    });
    const afterKey = await jira(tenant);
    // Ordem de criação dos projetos: Pagamentos (semeado antes) vem primeiro.
    expect(afterKey.webhookJql).toBe("project IN (PAG, CHK)");

    await patch(tenant, checkoutId, { name: "Checkout BR" });
    expect((await jira(tenant)).webhookExternalIds).toEqual(afterKey.webhookExternalIds);

    await patch(tenant, tenant.projects.Pagamentos!, { name: "Pagamentos", archived: true });
    expect((await jira(tenant)).webhookJql).toBe("project IN (CHK)");
    await patch(tenant, tenant.projects.Pagamentos!, { name: "Pagamentos", archived: false });
    expect((await jira(tenant)).webhookJql).toBe("project IN (PAG, CHK)");

    await patch(tenant, checkoutId, { name: "Checkout BR", issueTrackerProjectKey: null });
    expect((await jira(tenant)).webhookJql).toBe("project IN (PAG)");
  });

  it("Jira fora: a resposta não muda e o webhook continua como estava", async () => {
    const tenant = await newTenant();
    await connectJira(tenant);
    await create(tenant, { name: "Checkout", issueTrackerProjectKey: "CHK" });
    const before = await jira(tenant);

    const original = t.integrations.issueTracker.create;
    const spy = vi.spyOn(t.integrations.issueTracker, "create").mockImplementation((connection) => {
      const tracker: IssueTrackerProvider = original(connection);
      tracker.deleteWebhooks = async () => {
        throw new IntegrationError("unavailable", "Jira fora do ar.");
      };
      return tracker;
    });
    try {
      const res = await create(tenant, { name: "Pagamentos 2", issueTrackerProjectKey: "PG2" });
      expect(res.status).toBe(201);
      const archived = await patch(tenant, tenant.projects.CRM!, { name: "CRM", archived: true });
      expect(archived.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(await jira(tenant)).toMatchObject({
      webhookJql: before.webhookJql,
      webhookExternalIds: before.webhookExternalIds,
    });
  });

  it("sem Jira conectado, criar com chave funciona normalmente", async () => {
    const tenant = await newTenant();
    expect((await create(tenant, { name: "Checkout", issueTrackerProjectKey: "CHK" })).status).toBe(
      201,
    );
  });
});
