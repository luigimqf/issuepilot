// T16/T17: API dos templates de tarefa (RF-008, feature 004).
import {
  ISSUE_TEMPLATE_MESSAGES,
  issueTemplateListSchema,
  issueTemplateSchema,
} from "@issue-pilot/contracts";
import { renderIssueTemplateModel } from "@issue-pilot/domain";
import { missingMarkdownSections } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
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

const field = (key: string, label: string, extra: Record<string, unknown> = {}) => ({
  key,
  label,
  required: true,
  help: null,
  example: null,
  ...extra,
});

const BUG_FIELDS = [
  field("passos", "Passos para reproduzir"),
  field("resultado_esperado", "Resultado esperado"),
  field("ambiente", "Ambiente", { required: false }),
];

const bug = (extra: Record<string, unknown> = {}) => ({
  issueType: "bug",
  fields: BUG_FIELDS,
  ...extra,
});

const post = (tenant: SeededTenant, body: unknown, user = "po") =>
  call(t.baseUrl, "POST", "/issue-templates", { token: tenant.users[user]!.token, body });

const put = (tenant: SeededTenant, id: string, body: unknown, user = "po") =>
  call(t.baseUrl, "PUT", `/issue-templates/${id}`, { token: tenant.users[user]!.token, body });

const del = (tenant: SeededTenant, id: string, user = "po") =>
  call(t.baseUrl, "DELETE", `/issue-templates/${id}`, { token: tenant.users[user]!.token });

const list = async (tenant: SeededTenant, query = "", user = "po") => {
  const res = await call(t.baseUrl, "GET", `/issue-templates${query}`, {
    token: tenant.users[user]!.token,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return issueTemplateListSchema.parse(res.body).data!;
};

async function created(tenant: SeededTenant, body: unknown = bug(), user = "po") {
  const res = await post(tenant, body, user);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return issueTemplateSchema.parse(res.body);
}

describe("POST /issue-templates", () => {
  it("cria o padrão do tenant na versão 1 e grava issue_template.created", async () => {
    const tenant = await newTenant();
    const template = await created(tenant);
    expect(template).toMatchObject({
      issueType: "bug",
      projectId: null,
      version: 1,
      fields: BUG_FIELDS,
    });
    const events = await eventsOf(t.db, tenant.id, "issue_template.created");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: tenant.users.po!.id,
      projectId: null,
      payload: {
        templateId: template.id,
        issueType: "bug",
        scope: "tenant",
        version: 1,
        fieldCount: 3,
        requiredCount: 2,
      },
    });
    expect(JSON.stringify(events[0]!.payload)).not.toContain("Passos");
  });

  it("cria a sobreposição de um projeto; o mesmo tipo convive no tenant e nos projetos", async () => {
    const tenant = await newTenant();
    await created(tenant);
    const override = await created(tenant, bug({ projectId: tenant.projects.Pagamentos }));
    expect(override.projectId).toBe(tenant.projects.Pagamentos);
    await created(tenant, bug({ projectId: tenant.projects.CRM }));
    const events = await eventsOf(t.db, tenant.id, "issue_template.created");
    expect(events.map((e) => e.projectId).sort()).toEqual(
      [null, tenant.projects.Pagamentos, tenant.projects.CRM].sort(),
    );
  });

  it("apara os textos e transforma ajuda e exemplo vazios em nulo", async () => {
    const tenant = await newTenant();
    const template = await created(tenant, {
      issueType: "feature",
      fields: [
        {
          key: "contexto",
          label: "  Contexto ",
          required: true,
          help: " ",
          example: " Hoje o lojista... ",
        },
      ],
    });
    expect(template.fields).toEqual([
      {
        key: "contexto",
        label: "Contexto",
        required: true,
        help: null,
        example: "Hoje o lojista...",
      },
    ]);
  });

  it("sem campos → 400 com o texto da spec", async () => {
    const tenant = await newTenant();
    for (const body of [{ issueType: "bug", fields: [] }, { issueType: "bug" }]) {
      expect(await post(tenant, body)).toMatchObject({
        status: 400,
        body: { code: "VALIDATION_ERROR", message: ISSUE_TEMPLATE_MESSAGES.noFields },
      });
    }
  });

  it("chave repetida → 400 com o texto da spec, apontando o campo", async () => {
    const tenant = await newTenant();
    const res = await post(tenant, {
      issueType: "bug",
      fields: [
        field("criterios_aceite", "Critérios de aceite"),
        field("criterios_aceite", "Critérios (QA)"),
      ],
    });
    expect(res).toMatchObject({
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        message: ISSUE_TEMPLATE_MESSAGES.duplicateKey,
        details: [{ field: "fields.1.key", message: ISSUE_TEMPLATE_MESSAGES.duplicateKey }],
      },
    });
  });

  it("rótulo repetido (outra caixa, espaços nas pontas) → 400 com o texto da spec", async () => {
    const tenant = await newTenant();
    const res = await post(tenant, {
      issueType: "bug",
      fields: [field("a", "Critérios de aceite"), field("b", " critérios de ACEITE ")],
    });
    expect(res).toMatchObject({
      status: 400,
      body: { code: "VALIDATION_ERROR", message: ISSUE_TEMPLATE_MESSAGES.duplicateLabel },
    });
  });

  it("tipo fora dos 4, chave fora do padrão e rótulo em duas linhas → 400", async () => {
    const tenant = await newTenant();
    for (const body of [
      { issueType: "epic", fields: BUG_FIELDS },
      { issueType: "bug", fields: [field("Passos", "Passos")] },
      { issueType: "bug", fields: [field("passos", "Passos\npara reproduzir")] },
      { issueType: "bug", fields: BUG_FIELDS, projectId: "nao-e-uuid" },
    ]) {
      expect((await post(tenant, body)).status).toBe(400);
    }
  });

  it("duplicado no mesmo escopo → 409 com o tipo no texto", async () => {
    const tenant = await newTenant();
    await created(tenant);
    expect(await post(tenant, bug())).toMatchObject({
      status: 409,
      body: { code: "CONFLICT", message: ISSUE_TEMPLATE_MESSAGES.duplicate("Bug") },
    });
    await created(tenant, bug({ projectId: tenant.projects.Pagamentos }));
    expect(await post(tenant, bug({ projectId: tenant.projects.Pagamentos }))).toMatchObject({
      status: 409,
      body: { message: "Já existe um template para Bug neste escopo. Edite o existente." },
    });
    expect(await eventsOf(t.db, tenant.id, "issue_template.created")).toHaveLength(2);
  });

  it("dois POST simultâneos: um cria, o outro recebe o 409 (único do banco)", async () => {
    const tenant = await newTenant();
    const results = await Promise.all([
      post(tenant, bug({ issueType: "spike" })),
      post(tenant, bug({ issueType: "spike" })),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body).toMatchObject({
      code: "CONFLICT",
      message: ISSUE_TEMPLATE_MESSAGES.duplicate("Spike"),
    });
  });

  it("Developer e Auditor → 403 FORBIDDEN antes da validação do corpo", async () => {
    const tenant = await newTenant();
    for (const user of ["dev", "devPag", "auditor"]) {
      expect(await post(tenant, bug(), user), user).toMatchObject({
        status: 403,
        body: { code: "FORBIDDEN" },
      });
      expect((await post(tenant, { issueType: "epic" }, user)).status, user).toBe(403);
    }
    expect(await list(tenant)).toEqual([]);
  });

  it("Tenant Admin, Tech Lead e PO criam", async () => {
    const tenant = await newTenant();
    await created(tenant, bug(), "admin");
    await created(tenant, bug({ issueType: "feature" }), "lead");
    await created(tenant, bug({ issueType: "chore" }), "po");
  });

  it("Tech Lead restrito: cria no próprio projeto, 403 no padrão do tenant, 404 em outro projeto", async () => {
    const tenant = await newTenant();
    await created(tenant, bug({ projectId: tenant.projects.Pagamentos }), "leadPag");
    expect(await post(tenant, bug(), "leadPag")).toMatchObject({
      status: 403,
      body: { code: "FORBIDDEN" },
    });
    expect(await post(tenant, bug({ projectId: tenant.projects.CRM }), "leadPag")).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND" },
    });
  });

  it("projeto inexistente ou de outro tenant → 404", async () => {
    const [acme, globex] = [await newTenant(), await newTenant()];
    for (const projectId of [uuidv7(), globex.projects.Pagamentos]) {
      expect((await post(acme, bug({ projectId }))).status).toBe(404);
    }
    expect(await list(globex, `?projectId=${globex.projects.Pagamentos}`)).toEqual([]);
  });

  it("projeto arquivado é aceito", async () => {
    const tenant = await newTenant();
    await call(t.baseUrl, "PATCH", `/projects/${tenant.projects.CRM}`, {
      token: tenant.users.admin!.token,
      body: { name: "CRM", archived: true },
    });
    await created(tenant, bug({ projectId: tenant.projects.CRM }));
  });
});

describe("GET /issue-templates", () => {
  it("sem projectId: só o padrão do tenant, na ordem dos tipos", async () => {
    const tenant = await newTenant();
    const spike = await created(tenant, bug({ issueType: "spike" }));
    const tenantBug = await created(tenant);
    await created(tenant, bug({ projectId: tenant.projects.Pagamentos }));
    expect((await list(tenant)).map((x) => x.id)).toEqual([tenantBug.id, spike.id]);
  });

  it("com projectId: o efetivo por tipo, com a origem em projectId", async () => {
    const tenant = await newTenant();
    const tenantBug = await created(tenant);
    const tenantFeature = await created(tenant, bug({ issueType: "feature" }));
    const paymentsBug = await created(tenant, bug({ projectId: tenant.projects.Pagamentos }));
    const paymentsChore = await created(
      tenant,
      bug({ issueType: "chore", projectId: tenant.projects.Pagamentos }),
    );

    const payments = await list(tenant, `?projectId=${tenant.projects.Pagamentos}`);
    expect(payments.map((x) => [x.issueType, x.id, x.projectId])).toEqual([
      ["feature", tenantFeature.id, null],
      ["bug", paymentsBug.id, tenant.projects.Pagamentos],
      ["chore", paymentsChore.id, tenant.projects.Pagamentos],
    ]);
    const crm = await list(tenant, `?projectId=${tenant.projects.CRM}`);
    expect(crm.map((x) => x.id)).toEqual([tenantFeature.id, tenantBug.id]);
  });

  it("qualquer papel lê o padrão do tenant; projeto sem acesso, inexistente ou de outro tenant → 404", async () => {
    const [tenant, globex] = [await newTenant(), await newTenant()];
    await created(tenant);
    for (const user of ["admin", "lead", "dev", "devPag", "auditor"]) {
      expect(await list(tenant, "", user), user).toHaveLength(1);
    }
    expect(await list(tenant, `?projectId=${tenant.projects.Pagamentos}`, "devPag")).toHaveLength(
      1,
    );
    const token = tenant.users.devPag!.token;
    for (const projectId of [tenant.projects.CRM, uuidv7(), globex.projects.Pagamentos]) {
      const res = await call(t.baseUrl, "GET", `/issue-templates?projectId=${projectId}`, {
        token: projectId === tenant.projects.CRM ? token : tenant.users.admin!.token,
      });
      expect(res.status, String(projectId)).toBe(404);
    }
    const invalid = await call(t.baseUrl, "GET", "/issue-templates?projectId=x", {
      token: tenant.users.admin!.token,
    });
    expect(invalid.status).toBe(400);
  });

  it("um tenant não vê os templates do outro", async () => {
    const [acme, globex] = [await newTenant(), await newTenant()];
    await created(acme);
    expect(await list(globex)).toEqual([]);
  });
});

describe("PUT /issue-templates/{templateId}", () => {
  const required = (fields: typeof BUG_FIELDS, key: string) =>
    fields.map((f) => (f.key === key ? { ...f, required: true } : f));

  it("mudar os campos sobe a versão e grava issue_template.updated", async () => {
    const tenant = await newTenant();
    const template = await created(tenant);
    const res = await put(tenant, template.id, bug({ fields: required(BUG_FIELDS, "ambiente") }));
    expect(res.status).toBe(200);
    const updated = issueTemplateSchema.parse(res.body);
    expect(updated).toMatchObject({
      id: template.id,
      version: 2,
      issueType: "bug",
      projectId: null,
    });
    expect(updated.fields.find((f) => f.key === "ambiente")?.required).toBe(true);
    const events = await eventsOf(t.db, tenant.id, "issue_template.updated");
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      templateId: template.id,
      version: 2,
      requiredCount: 3,
    });
    expect((await list(tenant))[0]!.version).toBe(2);
  });

  it("salvar sem mudança → 200, mesma versão e nenhum evento", async () => {
    const tenant = await newTenant();
    const template = await created(tenant);
    const res = await put(tenant, template.id, bug());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: template.id, version: 1 });
    expect(await eventsOf(t.db, tenant.id, "issue_template.updated")).toHaveLength(0);
  });

  it("trocar o tipo ou o escopo → 400 e nada muda", async () => {
    const tenant = await newTenant();
    const template = await created(tenant);
    for (const body of [
      bug({ issueType: "feature" }),
      bug({ projectId: tenant.projects.Pagamentos }),
    ]) {
      expect(await put(tenant, template.id, body)).toMatchObject({
        status: 400,
        body: { code: "VALIDATION_ERROR" },
      });
    }
    expect((await list(tenant))[0]).toMatchObject({
      issueType: "bug",
      projectId: null,
      version: 1,
    });
  });

  it("mesmas validações de campos do POST", async () => {
    const tenant = await newTenant();
    const template = await created(tenant);
    expect((await put(tenant, template.id, { issueType: "bug", fields: [] })).body).toMatchObject({
      message: ISSUE_TEMPLATE_MESSAGES.noFields,
    });
    expect(
      (await put(tenant, template.id, bug({ fields: [field("a", "A"), field("a", "B")] }))).body,
    ).toMatchObject({ message: ISSUE_TEMPLATE_MESSAGES.duplicateKey });
    expect(
      (await put(tenant, template.id, bug({ fields: [field("a", "A"), field("b", "a")] }))).body,
    ).toMatchObject({ message: ISSUE_TEMPLATE_MESSAGES.duplicateLabel });
  });

  it("inexistente, id inválido ou de outro tenant → 404", async () => {
    const [acme, globex] = [await newTenant(), await newTenant()];
    const other = await created(globex);
    for (const id of [uuidv7(), "nao-e-uuid", other.id]) {
      expect((await put(acme, id, bug())).status, id).toBe(404);
    }
    expect((await list(globex))[0]!.version).toBe(1);
  });

  it("permissão pelo escopo do template gravado", async () => {
    const tenant = await newTenant();
    const tenantBug = await created(tenant);
    const paymentsBug = await created(tenant, bug({ projectId: tenant.projects.Pagamentos }));
    const crmBug = await created(tenant, bug({ projectId: tenant.projects.CRM }));
    const change = (projectId: string | null) =>
      bug({ projectId, fields: required(BUG_FIELDS, "ambiente") });

    expect((await put(tenant, tenantBug.id, change(null), "dev")).status).toBe(403);
    expect((await put(tenant, tenantBug.id, change(null), "leadPag")).status).toBe(403);
    expect((await put(tenant, crmBug.id, change(tenant.projects.CRM!), "leadPag")).status).toBe(
      404,
    );
    expect(
      (await put(tenant, paymentsBug.id, change(tenant.projects.Pagamentos!), "leadPag")).status,
    ).toBe(200);
    expect((await put(tenant, tenantBug.id, change(null), "lead")).status).toBe(200);
  });
});

describe("DELETE /issue-templates/{templateId}", () => {
  it("remove e grava issue_template.deleted; a sobreposição do projeto continua", async () => {
    const tenant = await newTenant();
    const tenantBug = await created(tenant);
    const paymentsBug = await created(tenant, bug({ projectId: tenant.projects.Pagamentos }));
    const res = await del(tenant, tenantBug.id);
    expect(res.status).toBe(204);
    expect(await list(tenant)).toEqual([]);
    expect(
      (await list(tenant, `?projectId=${tenant.projects.Pagamentos}`)).map((x) => x.id),
    ).toEqual([paymentsBug.id]);
    const events = await eventsOf(t.db, tenant.id, "issue_template.deleted");
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      templateId: tenantBug.id,
      issueType: "bug",
      scope: "tenant",
    });
    expect((await del(tenant, tenantBug.id)).status).toBe(404);
  });

  it("remover a sobreposição faz o projeto voltar ao padrão do tenant", async () => {
    const tenant = await newTenant();
    const tenantBug = await created(tenant);
    const paymentsBug = await created(tenant, bug({ projectId: tenant.projects.Pagamentos }));
    expect((await del(tenant, paymentsBug.id)).status).toBe(204);
    expect(
      (await list(tenant, `?projectId=${tenant.projects.Pagamentos}`)).map((x) => x.id),
    ).toEqual([tenantBug.id]);
    await created(tenant, bug({ projectId: tenant.projects.Pagamentos }));
  });

  it("permissão pelo escopo; template de outro tenant → 404", async () => {
    const [tenant, globex] = [await newTenant(), await newTenant()];
    const tenantBug = await created(tenant);
    const crmBug = await created(tenant, bug({ projectId: tenant.projects.CRM }));
    const paymentsBug = await created(tenant, bug({ projectId: tenant.projects.Pagamentos }));
    const other = await created(globex);
    expect((await del(tenant, tenantBug.id, "dev")).status).toBe(403);
    expect((await del(tenant, tenantBug.id, "leadPag")).status).toBe(403);
    expect((await del(tenant, crmBug.id, "leadPag")).status).toBe(404);
    expect((await del(tenant, paymentsBug.id, "leadPag")).status).toBe(204);
    expect((await del(tenant, other.id)).status).toBe(404);
    expect(await list(globex)).toHaveLength(1);
  });
});

describe("Copiar modelo × leitura das seções (decisão de 2026-12-06)", () => {
  const fields = [
    field("passos", "Passos para reproduzir", {
      help: "Descreva o caminho até o erro.",
      example: "1. Abrir o extrato. 2. Filtrar por data.",
    }),
    field("ambiente", "Ambiente", { required: false, help: "Produção ou homologação." }),
    field("criterios", "Critérios de aceite"),
  ];
  const requiredLabels = fields.filter((f) => f.required).map((f) => f.label);

  it("o modelo colado sem edição deixa todas as seções obrigatórias faltando", () => {
    expect(missingMarkdownSections(renderIssueTemplateModel(fields), requiredLabels)).toEqual(
      requiredLabels,
    );
  });

  it("preencher uma seção tira só ela da lista", () => {
    const filled = renderIssueTemplateModel(fields).replace(
      "## Critérios de aceite",
      "## Critérios de aceite\nDado um extrato, quando filtro por data, então vejo só o período.",
    );
    expect(missingMarkdownSections(filled, requiredLabels)).toEqual(["Passos para reproduzir"]);
  });
});
