// T15/T16: repositórios vinculados e checagem do CLAUDE.md (RF-004).
import {
  claudeMdCheckSchema,
  PROJECT_MESSAGES,
  RULE_MESSAGES,
  repositoryListSchema,
  repositorySchema,
  ruleSchema,
} from "@issue-pilot/contracts";
import {
  consistencyFindingsRepo,
  integrationsRepo,
  repositoriesRepo,
  rulesRepo,
} from "@issue-pilot/db";
import {
  FAKE_GITHUB_REPOSITORIES,
  IntegrationError,
  type GitProvider,
} from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  oauthCallback,
  seedDocumentVersion,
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

const repoId = (fullName: string) =>
  FAKE_GITHUB_REPOSITORIES.find((r) => r.fullName === fullName)!.id;

const newTenant = () =>
  seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos", "CRM"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      dev: { roles: [{ roleKey: "developer" }] },
      devPag: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
      leadPag: { roles: [{ roleKey: "tech_lead", project: "Pagamentos" }] },
    },
  });

/** Conecta o GitHub (fake-ok) e devolve o id da instalação. */
async function connectGithub(tenant: SeededTenant): Promise<string> {
  const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, "github");
  const params = Object.fromEntries(started.url.searchParams);
  const back = await oauthCallback(t.baseUrl, "github", params, started.cookie);
  expect(back.status).toBe(302);
  return params.installation_id!;
}

const link = (
  tenant: SeededTenant,
  project: string,
  fullName: string,
  token = tenant.users.admin!.token,
) =>
  call(t.baseUrl, "POST", `/projects/${tenant.projects[project]}/repositories`, {
    token,
    body: { externalId: repoId(fullName) },
  });

const linkOk = async (tenant: SeededTenant, project: string, fullName: string) => {
  const res = await link(tenant, project, fullName);
  expect(res.status).toBe(201);
  return repositorySchema.parse(res.body);
};

const available = (tenant: SeededTenant, token = tenant.users.admin!.token, query = "") =>
  call<{ data: Array<{ externalId: string; fullName: string; linkedProjectId: string | null }> }>(
    t.baseUrl,
    "GET",
    `/integrations/git/repositories${query}`,
    { token },
  );

/** Faz o GitHub fake falhar com `code` em toda chamada. */
function githubFails(code: "unavailable" | "revoked") {
  const original = t.integrations.git.create;
  return vi.spyOn(t.integrations.git, "create").mockImplementation((connection) => {
    const git: GitProvider = original(connection);
    const fail = async () => {
      throw new IntegrationError(code, "falha simulada");
    };
    return { ...git, listRepositories: fail, getFile: fail, getBranchHead: fail };
  });
}

describe("POST /projects/{id}/repositories", () => {
  it("vincula com os três status do CLAUDE.md, lidos no commit do branch padrão", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const payments = await linkOk(tenant, "Pagamentos", "acme/payments");
    expect(payments).toMatchObject({
      projectId: tenant.projects.Pagamentos,
      provider: "github",
      fullName: "acme/payments",
      defaultBranch: "main",
      claudeMd: {
        status: "valid",
        missingSections: [],
        commitSha: FAKE_GITHUB_REPOSITORIES[0]!.head,
      },
    });
    expect(payments.claudeMd.checkedAt).toBeTruthy();
    expect((await linkOk(tenant, "Pagamentos", "acme/legacy")).claudeMd).toMatchObject({
      status: "missing",
      missingSections: [],
    });
    expect((await linkOk(tenant, "CRM", "acme/web")).claudeMd).toMatchObject({
      status: "invalid",
      missingSections: ["Exemplos de referência"],
    });
    const events = await eventsOf(t.db, tenant.id, "repository.linked");
    expect(events.map((e) => e.payload)).toContainEqual(
      expect.objectContaining({ repositoryId: payments.id, projectId: tenant.projects.Pagamentos }),
    );
    // Feature 015: o projeto vai também na coluna (a auditoria filtra o escopo por ela).
    expect(events.map((e) => e.projectId)).toContain(tenant.projects.Pagamentos);
  });

  it("aparece no projeto (GET /projects/{id} e /repositories)", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const repo = await linkOk(tenant, "Pagamentos", "acme/payments");
    const listed = await call(
      t.baseUrl,
      "GET",
      `/projects/${tenant.projects.Pagamentos}/repositories`,
      {
        token: tenant.users.devPag!.token,
      },
    );
    expect(listed.status).toBe(200);
    expect(repositoryListSchema.parse(listed.body).data!.map((r) => r.id)).toEqual([repo.id]);
    const project = await call<{ repositories: Array<{ id: string }> }>(
      t.baseUrl,
      "GET",
      `/projects/${tenant.projects.Pagamentos}`,
      { token: tenant.users.admin!.token },
    );
    expect(project.body.repositories.map((r) => r.id)).toEqual([repo.id]);
    const hidden = await call(t.baseUrl, "GET", `/projects/${tenant.projects.CRM}/repositories`, {
      token: tenant.users.devPag!.token,
    });
    expect(hidden.status).toBe(404);
  });

  it("já vinculado a outro projeto → 409 citando o projeto", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    await linkOk(tenant, "Pagamentos", "acme/payments");
    expect(await link(tenant, "CRM", "acme/payments")).toMatchObject({
      status: 409,
      body: { code: "CONFLICT", message: PROJECT_MESSAGES.alreadyLinked("Pagamentos") },
    });
  });

  it("fora da instalação → 404", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const res = await call(
      t.baseUrl,
      "POST",
      `/projects/${tenant.projects.Pagamentos}/repositories`,
      {
        token: tenant.users.admin!.token,
        body: { externalId: "999999" },
      },
    );
    expect(res).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND", message: PROJECT_MESSAGES.repositoryNotFound },
    });
  });

  it("GitHub não conectado → 424 com o texto da spec; revogado e fora do ar → textos da 002", async () => {
    const tenant = await newTenant();
    expect(await link(tenant, "Pagamentos", "acme/payments")).toMatchObject({
      status: 424,
      body: { code: "INTEGRATION_UNAVAILABLE", message: PROJECT_MESSAGES.githubNotConnected },
    });
    await connectGithub(tenant);
    for (const [code, message] of [
      ["revoked", "Não foi possível acessar o GitHub. Reconecte a integração."],
      ["unavailable", "O GitHub não respondeu. Tente de novo em alguns minutos."],
    ] as const) {
      const spy = githubFails(code);
      try {
        expect(await link(tenant, "Pagamentos", "acme/payments")).toMatchObject({
          status: 424,
          body: { code: "INTEGRATION_UNAVAILABLE", message },
        });
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("Tech Lead restrito vincula no próprio projeto; no alheio → 404; Developer → 403", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    expect(
      (await link(tenant, "Pagamentos", "acme/payments", tenant.users.leadPag!.token)).status,
    ).toBe(201);
    expect((await link(tenant, "CRM", "acme/web", tenant.users.leadPag!.token)).status).toBe(404);
    expect(await link(tenant, "Pagamentos", "acme/web", tenant.users.devPag!.token)).toMatchObject({
      status: 403,
      body: { code: "FORBIDDEN" },
    });
  });

  it("projeto inexistente → 404", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const res = await call(t.baseUrl, "POST", `/projects/${uuidv7()}/repositories`, {
      token: tenant.users.admin!.token,
      body: { externalId: repoId("acme/payments") },
    });
    expect(res.status).toBe(404);
  });
});

describe("GET /integrations/git/repositories", () => {
  it("lista com linkedProjectId e filtra por q", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    await linkOk(tenant, "Pagamentos", "acme/payments");
    const res = await available(tenant);
    expect(res.status).toBe(200);
    expect(res.body.data).toContainEqual({
      externalId: repoId("acme/payments"),
      fullName: "acme/payments",
      defaultBranch: "main",
      linkedProjectId: tenant.projects.Pagamentos,
    });
    expect(res.body.data.find((r) => r.fullName === "acme/web")!.linkedProjectId).toBeNull();
    const filtered = await available(tenant, tenant.users.admin!.token, "?q=LEG");
    expect(filtered.body.data.map((r) => r.fullName)).toEqual(["acme/legacy"]);
  });

  it("Tech Lead restrito lista; Developer → 403; sem GitHub → 424", async () => {
    const tenant = await newTenant();
    expect(await available(tenant)).toMatchObject({
      status: 424,
      body: { message: PROJECT_MESSAGES.githubNotConnected },
    });
    await connectGithub(tenant);
    expect((await available(tenant, tenant.users.leadPag!.token)).status).toBe(200);
    expect(await available(tenant, tenant.users.dev!.token)).toMatchObject({
      status: 403,
      body: { code: "FORBIDDEN" },
    });
  });
});

describe("DELETE /repositories/{id}", () => {
  it("desvincula com repository.unlinked; segunda vez → 404", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const repo = await linkOk(tenant, "Pagamentos", "acme/payments");
    const del = () =>
      call(t.baseUrl, "DELETE", `/repositories/${repo.id}`, { token: tenant.users.leadPag!.token });
    expect((await del()).status).toBe(204);
    expect((await del()).status).toBe(404);
    const events = await eventsOf(t.db, tenant.id, "repository.unlinked");
    expect(events.map((e) => e.payload)).toContainEqual(
      expect.objectContaining({ repositoryId: repo.id }),
    );
    expect(events.find((e) => e.payload.repositoryId === repo.id)?.projectId).toBe(
      tenant.projects.Pagamentos,
    );
    // Pode ser vinculado de novo, em outro projeto.
    expect((await link(tenant, "CRM", "acme/payments")).status).toBe(201);
  });

  it("sem acesso ao projeto → 404; Developer com acesso → 403; outro tenant → 404", async () => {
    const tenant = await newTenant();
    const other = await newTenant();
    await connectGithub(tenant);
    const crm = await linkOk(tenant, "CRM", "acme/web");
    const pag = await linkOk(tenant, "Pagamentos", "acme/payments");
    expect(
      (
        await call(t.baseUrl, "DELETE", `/repositories/${crm.id}`, {
          token: tenant.users.leadPag!.token,
        })
      ).status,
    ).toBe(404);
    expect(
      await call(t.baseUrl, "DELETE", `/repositories/${pag.id}`, {
        token: tenant.users.devPag!.token,
      }),
    ).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });
    expect(
      (
        await call(t.baseUrl, "DELETE", `/repositories/${pag.id}`, {
          token: other.users.admin!.token,
        })
      ).status,
    ).toBe(404);
  });
});

describe("POST /repositories/{id}/claude-md-check (T16)", () => {
  const check = (repositoryId: string, token: string, body?: unknown) =>
    call(t.baseUrl, "POST", `/repositories/${repositoryId}/claude-md-check`, { token, body });

  it("o arquivo muda no GitHub: atualiza status, commit e data e grava o evento", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const repo = await linkOk(tenant, "Pagamentos", "acme/legacy");
    const newHead = "b".repeat(40);
    const state = t.integrations.state;
    const previousHead = state.branchHeads.get("acme/legacy@main")!;
    const valid = state.files.get(`acme/payments@main:CLAUDE.md`)!.content;
    state.branchHeads.set("acme/legacy@main", newHead);
    state.setFile("acme/legacy", newHead, "CLAUDE.md", valid);
    try {
      const res = await check(repo.id, tenant.users.devPag!.token);
      expect(res.status).toBe(200);
      const result = claudeMdCheckSchema.parse(res.body);
      expect(result).toMatchObject({ status: "valid", missingSections: [], commitSha: newHead });
      expect(new Date(result.checkedAt!).getTime()).toBeGreaterThanOrEqual(
        new Date(repo.claudeMd.checkedAt!).getTime(),
      );
      const events = await eventsOf(t.db, tenant.id, "repository.claude_md_checked");
      expect(events.map((e) => e.payload)).toContainEqual(
        expect.objectContaining({ repositoryId: repo.id, status: "valid" }),
      );
      const checked = events.find((e) => e.payload.repositoryId === repo.id)!;
      expect(checked.projectId).toBe(checked.payload.projectId);
      expect(checked.projectId).toMatch(/^[0-9a-f-]{36}$/);
    } finally {
      state.branchHeads.set("acme/legacy@main", previousHead);
    }
  });

  it("sem mudança: não grava evento", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const repo = await linkOk(tenant, "Pagamentos", "acme/web");
    const res = await check(repo.id, tenant.users.admin!.token);
    expect(res.body).toMatchObject({
      status: "invalid",
      missingSections: ["Exemplos de referência"],
    });
    expect(await eventsOf(t.db, tenant.id, "repository.claude_md_checked")).toHaveLength(0);
  });

  it("sem acesso → 404; GitHub fora → 424", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const crm = await linkOk(tenant, "CRM", "acme/web");
    expect((await check(crm.id, tenant.users.devPag!.token)).status).toBe(404);
    expect((await check(uuidv7(), tenant.users.admin!.token)).status).toBe(404);
    const spy = githubFails("unavailable");
    try {
      expect((await check(crm.id, tenant.users.admin!.token)).status).toBe(424);
    } finally {
      spy.mockRestore();
    }
  });

  it("GitHub desconectado → 424 com o texto de conectar", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const repo = await linkOk(tenant, "Pagamentos", "acme/payments");
    await t.db.withTenant(tenant.id, async (tx) => {
      const github = await integrationsRepo.findIntegrationByProvider(tx, "github");
      await integrationsRepo.updateIntegration(tx, github!.id, { status: "disconnected" });
    });
    expect(await check(repo.id, tenant.users.admin!.token)).toMatchObject({
      status: 424,
      body: { message: PROJECT_MESSAGES.githubNotConnected },
    });
  });
});

// Feature 005 (T20): o repositório é apagado no desvínculo e as regras dele ficam, arquivadas.
describe("DELETE /repositories/{id} arquiva as regras do repositório", () => {
  const rule = (extra: Record<string, unknown>) => ({
    title: "Nunca registrar dados pessoais em logs",
    description: "Logs não podem conter CPF.",
    category: "compliance",
    severity: "blocker",
    scopeType: "tenant",
    ...extra,
  });

  async function createRule(tenant: SeededTenant, body: Record<string, unknown>) {
    const res = await call<{ id: string }>(t.baseUrl, "POST", "/rules", {
      token: tenant.users.admin!.token,
      body: rule(body),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return ruleSchema.parse(res.body);
  }

  const getRule = async (tenant: SeededTenant, id: string) => {
    const res = await call(t.baseUrl, "GET", `/rules/${id}`, { token: tenant.users.admin!.token });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return ruleSchema.parse(res.body);
  };

  it("regras ativas do repositório ficam arquivadas, com um rule.archived por regra; as outras não mudam", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const web = await linkOk(tenant, "Pagamentos", "acme/web");
    const payments = await linkOk(tenant, "Pagamentos", "acme/payments");
    const a = await createRule(tenant, {
      scopeType: "repository",
      scopeId: web.id,
      title: "Regra A",
    });
    const b = await createRule(tenant, {
      scopeType: "repository",
      scopeId: web.id,
      title: "Regra B",
    });
    const archivedBefore = await createRule(tenant, {
      scopeType: "repository",
      scopeId: web.id,
      title: "Regra C",
    });
    await call(t.baseUrl, "POST", `/rules/${archivedBefore.id}/decision`, {
      token: tenant.users.admin!.token,
      body: { action: "archive" },
    });
    const ofPayments = await createRule(tenant, { scopeType: "repository", scopeId: payments.id });
    const ofProject = await createRule(tenant, {
      scopeType: "project",
      scopeId: tenant.projects.Pagamentos,
    });
    const ofTenant = await createRule(tenant, {});
    // Achado aberto entre uma regra do repositório e a de tenant: some com o arquivamento.
    await t.db.withTenant(tenant.id, (tx) =>
      consistencyFindingsRepo.insertFinding(tx, {
        id: uuidv7(),
        tenantId: tenant.id,
        kind: "rule_rule",
        ruleVersionIds: [a.currentVersionId, ofTenant.currentVersionId],
        explanation: "Conflito de exemplo.",
      }),
    );

    const res = await call(t.baseUrl, "DELETE", `/repositories/${web.id}`, {
      token: tenant.users.leadPag!.token,
    });
    expect(res.status).toBe(204);

    for (const id of [a.id, b.id]) {
      expect(await getRule(tenant, id)).toMatchObject({
        status: "archived",
        scopeType: "repository",
        scopeId: web.id,
        // O repositório não existe mais: a regra fica com o id antigo e sem nome.
        scopeName: null,
      });
    }
    expect((await getRule(tenant, ofPayments.id)).status).toBe("active");
    expect((await getRule(tenant, ofProject.id)).status).toBe("active");
    expect(await getRule(tenant, ofTenant.id)).toMatchObject({ status: "active", conflicts: [] });

    const events = await eventsOf(t.db, tenant.id, "rule.archived");
    // Um da regra arquivada à mão e um por regra arquivada pelo desvínculo.
    const byUnlink = events.filter((e) => e.payload.reason === "repository_unlinked");
    expect(byUnlink.map((e) => e.payload.ruleId).sort()).toEqual([a.id, b.id].sort());
    for (const event of byUnlink) {
      expect(event).toMatchObject({
        actorType: "user",
        actorId: tenant.users.leadPag!.id,
        projectId: tenant.projects.Pagamentos,
      });
      expect(event.payload).toMatchObject({ repositoryId: web.id, repositoryFullName: "acme/web" });
    }
    expect(events.filter((e) => e.payload.reason === "manual")).toHaveLength(1);
    // As versões continuam consultáveis.
    const versions = await call<{ data: unknown[] }>(t.baseUrl, "GET", `/rules/${a.id}/versions`, {
      token: tenant.users.admin!.token,
    });
    expect(versions.body.data).toHaveLength(1);
  });

  it("sugeridas do repositório ficam recusadas, com um rule.rejected por regra; não podem mais ser aprovadas", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const web = await linkOk(tenant, "Pagamentos", "acme/web");
    const source = await seedDocumentVersion(t.db, tenant);
    const suggestedOf = async (scope: {
      scopeType: "tenant" | "repository";
      scopeId: string | null;
    }) =>
      t.db.withTenant(tenant.id, (tx) =>
        rulesRepo.insertSuggestedRule(tx, {
          id: uuidv7(),
          versionId: uuidv7(),
          tenantId: tenant.id,
          ...scope,
          title: "Sugerida de exemplo",
          description: "Sugerida a partir de um documento.",
          category: "code",
          severity: "warning",
          sourceDocumentVersionId: source.versionId,
        }),
      );
    const ofWeb = await suggestedOf({ scopeType: "repository", scopeId: web.id });
    const ofTenant = await suggestedOf({ scopeType: "tenant", scopeId: null });

    const res = await call(t.baseUrl, "DELETE", `/repositories/${web.id}`, {
      token: tenant.users.leadPag!.token,
    });
    expect(res.status).toBe(204);

    expect(await getRule(tenant, ofWeb.id)).toMatchObject({
      status: "rejected",
      scopeId: web.id,
      scopeName: null,
      approvedBy: null,
    });
    expect((await getRule(tenant, ofTenant.id)).status).toBe("suggested");
    const rejected = await eventsOf(t.db, tenant.id, "rule.rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      actorType: "user",
      actorId: tenant.users.leadPag!.id,
      projectId: tenant.projects.Pagamentos,
      ruleVersionIds: [ofWeb.currentVersionId],
    });
    expect(rejected[0]!.payload).toMatchObject({
      ruleId: ofWeb.id,
      reason: "repository_unlinked",
      repositoryId: web.id,
      repositoryFullName: "acme/web",
    });
    expect(await eventsOf(t.db, tenant.id, "rule.archived")).toEqual([]);

    // A sugerida recusada não vira regra ativa de um repositório que não existe mais.
    const approve = await call(t.baseUrl, "POST", `/rules/${ofWeb.id}/decision`, {
      token: tenant.users.admin!.token,
      body: { action: "approve" },
    });
    expect(approve).toMatchObject({
      status: 409,
      body: { code: "CONFLICT", message: RULE_MESSAGES.cannotDecide.approve },
    });
    // Nem dá para criar regra nova no repositório desvinculado.
    const create = await call(t.baseUrl, "POST", "/rules", {
      token: tenant.users.admin!.token,
      body: rule({ scopeType: "repository", scopeId: web.id }),
    });
    expect(create).toMatchObject({ status: 404, body: { code: "NOT_FOUND" } });
  });

  it("documentos de escopo repository são arquivados, com um knowledge.document_archived por documento", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const web = await linkOk(tenant, "Pagamentos", "acme/web");
    const payments = await linkOk(tenant, "Pagamentos", "acme/payments");
    const ofWeb = await seedDocumentVersion(t.db, tenant, {
      title: "guia-web.md",
      scopeType: "repository",
      scopeId: web.id,
    });
    const ofPayments = await seedDocumentVersion(t.db, tenant, {
      scopeType: "repository",
      scopeId: payments.id,
    });
    const ofProject = await seedDocumentVersion(t.db, tenant, {
      scopeType: "project",
      scopeId: tenant.projects.Pagamentos!,
    });
    const ofTenant = await seedDocumentVersion(t.db, tenant);

    const res = await call(t.baseUrl, "DELETE", `/repositories/${web.id}`, {
      token: tenant.users.leadPag!.token,
    });
    expect(res.status).toBe(204);

    const document = async (id: string) =>
      (
        await call<{ archivedAt: string | null; scopeId: string | null; scopeName: string | null }>(
          t.baseUrl,
          "GET",
          `/knowledge/documents/${id}`,
          { token: tenant.users.admin!.token },
        )
      ).body;
    const archived = await document(ofWeb.documentId);
    expect(archived.archivedAt).not.toBeNull();
    // O documento mantém o id do repositório apagado, sem nome para mostrar.
    expect(archived).toMatchObject({ scopeId: web.id, scopeName: null });
    for (const other of [ofPayments, ofProject, ofTenant]) {
      expect((await document(other.documentId)).archivedAt).toBeNull();
    }

    const events = await eventsOf(t.db, tenant.id, "knowledge.document_archived");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: "user",
      actorId: tenant.users.leadPag!.id,
      projectId: tenant.projects.Pagamentos,
    });
    expect(events[0]!.payload).toMatchObject({
      documentId: ofWeb.documentId,
      reason: "repository_unlinked",
      repositoryId: web.id,
      repositoryFullName: "acme/web",
    });
    expect(JSON.stringify(events[0]!.payload)).not.toContain("guia-web");
  });

  it("repositório sem regras desvincula como antes, sem rule.archived", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const web = await linkOk(tenant, "Pagamentos", "acme/web");
    const res = await call(t.baseUrl, "DELETE", `/repositories/${web.id}`, {
      token: tenant.users.admin!.token,
    });
    expect(res.status).toBe(204);
    expect(await eventsOf(t.db, tenant.id, "rule.archived")).toEqual([]);
  });
});

describe("GET /repositories/resolve (feature 007)", () => {
  let tenant: SeededTenant;
  let repositoryId: string;

  const resolve = (token: string, remoteUrl?: string) =>
    call(
      t.baseUrl,
      "GET",
      `/repositories/resolve${remoteUrl === undefined ? "" : `?remoteUrl=${encodeURIComponent(remoteUrl)}`}`,
      { token },
    );

  beforeAll(async () => {
    tenant = await newTenant();
    await connectGithub(tenant);
    const linked = await link(tenant, "Pagamentos", "acme/payments");
    expect(linked.status).toBe(201);
    repositoryId = (linked.body as { id: string }).id;
  });

  it.each([
    "git@github.com:acme/payments.git",
    "https://github.com/acme/payments",
    "https://github.com/acme/payments.git/",
    "ssh://git@github.com/acme/payments.git",
    "git@GitHub.com:Acme/Payments.git",
  ])("resolve %s para o repositório vinculado", async (remote) => {
    const res = await resolve(tenant.users.dev!.token, remote);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(repositorySchema.safeParse(res.body).success).toBe(true);
    expect(res.body).toMatchObject({
      id: repositoryId,
      projectId: tenant.projects.Pagamentos,
      fullName: "acme/payments",
      provider: "github",
    });
  });

  it("credencial embutida no remote não aparece na resposta", async () => {
    const res = await resolve(
      tenant.users.dev!.token,
      "https://ana:ghp_segredo@github.com/acme/payments.git",
    );
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("ghp_segredo");
  });

  it("repositório não vinculado, ou de outro host: 404", async () => {
    for (const remote of [
      "git@github.com:acme/checkout.git",
      "git@gitlab.com:acme/payments.git",
      "https://github.com/outra/payments",
      // Host com nome de propriedade de objeto: não pode cair no protótipo do mapa de provedores.
      "git@constructor:acme/payments.git",
      "git@__proto__:acme/payments.git",
      "ssh://git@constructor/acme/payments",
    ]) {
      const res = await resolve(tenant.users.dev!.token, remote);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        code: "NOT_FOUND",
        message: "Este repositório não está vinculado a nenhum projeto.",
      });
    }
  });

  it("projeto que o usuário não enxerga: 404, como não vinculado", async () => {
    const other = await seedTenant(t.db, {
      name: "Acme",
      projects: ["Pagamentos", "CRM"],
      users: {
        admin: { roles: [{ roleKey: "tenant_admin" }] },
        devCrm: { roles: [{ roleKey: "developer", project: "CRM" }] },
        devPag: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
      },
    });
    await connectGithub(other);
    expect((await link(other, "Pagamentos", "acme/payments")).status).toBe(201);
    const remote = "git@github.com:acme/payments.git";
    expect((await resolve(other.users.devCrm!.token, remote)).status).toBe(404);
    expect((await resolve(other.users.devPag!.token, remote)).status).toBe(200);
  });

  it("repositório de outro tenant não é resolvido", async () => {
    const globex = await seedTenant(t.db, {
      name: "Globex",
      users: { admin: { roles: [{ roleKey: "tenant_admin" }] } },
    });
    const res = await resolve(globex.users.admin!.token, "git@github.com:acme/payments.git");
    expect(res.status).toBe(404);
  });

  it("texto que não é remote de repositório, ou sem remoteUrl: 400", async () => {
    for (const remote of ["acme/payments", "/home/ana/repos/payments", "https://github.com/acme"]) {
      const res = await resolve(tenant.users.dev!.token, remote);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: "VALIDATION_ERROR",
        message: "Informe o endereço de um repositório Git.",
      });
    }
    expect((await resolve(tenant.users.dev!.token)).status).toBe(400);
    expect((await resolve("", "git@github.com:acme/payments.git")).status).toBe(401);
  });
});

describe("CLAUDE.md na feature 008: hash, modo content e checagem com as regras", () => {
  const check = (repositoryId: string, token: string, body?: unknown) =>
    call(t.baseUrl, "POST", `/repositories/${repositoryId}/claude-md-check`, { token, body });
  const row = (tenant: SeededTenant, repositoryId: string) =>
    t.db.withTenant(tenant.id, (tx) => repositoriesRepo.findRepository(tx, repositoryId));
  const openFindings = (tenant: SeededTenant, repositoryId: string) =>
    t.db.withTenant(tenant.id, (tx) =>
      consistencyFindingsRepo.listOpenClaudeMdFindings(tx, [repositoryId]),
    );
  const paymentsContent = () =>
    t.integrations.state.files.get("acme/payments@main:CLAUDE.md")!.content;

  /** Regra ativa do tenant com um achado aberto de CLAUDE.md × regra no repositório. */
  async function finding(tenant: SeededTenant, repositoryId: string): Promise<string> {
    const created = await call(t.baseUrl, "POST", "/rules", {
      token: tenant.users.admin!.token,
      body: {
        title: "Toda rota pública exige autenticação",
        description: "Descrição.",
        category: "security",
        severity: "blocker",
        scopeType: "tenant",
        scopeId: null,
      },
    });
    expect(created.status).toBe(201);
    const rule = ruleSchema.parse(created.body);
    await t.db.withTenant(tenant.id, (tx) =>
      consistencyFindingsRepo.insertFinding(tx, {
        id: uuidv7(),
        tenantId: tenant.id,
        kind: "claude_md_rule",
        repositoryId,
        claudeMdCommitSha: "abc",
        ruleVersionIds: [rule.currentVersionId],
        explanation: "O arquivo libera /public.",
      }),
    );
    return rule.currentVersionId;
  }

  it("o vínculo grava o hash do conteúdo e enfileira a checagem; sem arquivo, nada", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const payments = await linkOk(tenant, "Pagamentos", "acme/payments");
    const legacy = await linkOk(tenant, "Pagamentos", "acme/legacy");
    expect((await row(tenant, payments.id))?.claudeMdContentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await row(tenant, legacy.id))?.claudeMdContentSha256).toBeNull();
    expect(t.claudeMdQueue.forRepository(payments.id)).toEqual([
      { tenantId: tenant.id, repositoryId: payments.id },
    ]);
    expect(t.claudeMdQueue.forRepository(legacy.id)).toEqual([]);
  });

  it("revalidar enfileira enquanto o conteúdo não foi comparado; depois, só com conteúdo novo", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const repo = await linkOk(tenant, "Pagamentos", "acme/checkout");
    const jobs = () => t.claudeMdQueue.forRepository(repo.id).length;
    expect(jobs()).toBe(1);
    // A checagem do vínculo ainda não rodou (fila simulada): revalidar pede de novo.
    expect((await check(repo.id, tenant.users.admin!.token)).status).toBe(200);
    expect(jobs()).toBe(2);
    const sha = (await row(tenant, repo.id))!.claudeMdContentSha256!;
    await t.db.withTenant(tenant.id, (tx) =>
      repositoriesRepo.markClaudeMdConsistencyChecked(tx, repo.id, sha),
    );
    await check(repo.id, tenant.users.admin!.token);
    expect(jobs()).toBe(2);

    const state = t.integrations.state;
    const previousHead = state.branchHeads.get("acme/checkout@main")!;
    const newHead = "c".repeat(40);
    state.branchHeads.set("acme/checkout@main", newHead);
    state.setFile("acme/checkout", newHead, "CLAUDE.md", `${paymentsContent()}\nNota nova.\n`);
    try {
      await check(repo.id, tenant.users.admin!.token);
      expect(jobs()).toBe(3);
      expect((await row(tenant, repo.id))!.claudeMdContentSha256).not.toBe(sha);
    } finally {
      state.branchHeads.set("acme/checkout@main", previousHead);
    }
  });

  it("modo content: confere as seções e compara com o validado, sem gravar, sem evento e sem GitHub", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const repo = await linkOk(tenant, "Pagamentos", "acme/payments");
    const before = await row(tenant, repo.id);
    const queued = t.claudeMdQueue.jobs.length;
    const token = tenant.users.devPag!.token;
    // O GitHub fora do ar não atrapalha: o modo content não o chama.
    const spy = githubFails("unavailable");
    try {
      const same = await check(repo.id, token, { content: paymentsContent(), commitSha: "abc123" });
      expect(same.status).toBe(200);
      expect(claudeMdCheckSchema.parse(same.body)).toMatchObject({
        status: "valid",
        missingSections: [],
        matchesValidated: true,
        commitSha: "abc123",
      });
      // Fim de linha do Windows não conta como diferença.
      const crlf = await check(repo.id, token, {
        content: paymentsContent().replaceAll("\n", "\r\n"),
      });
      expect(crlf.body).toMatchObject({ status: "valid", matchesValidated: true, commitSha: null });

      const partial = paymentsContent().replace("## Exemplos de referência", "## Outra coisa");
      const different = await check(repo.id, token, { content: partial });
      expect(different.body).toMatchObject({
        status: "invalid",
        missingSections: ["Exemplos de referência"],
        matchesValidated: false,
      });
      expect((await check(repo.id, token, { content: "" })).body).toMatchObject({
        status: "invalid",
        matchesValidated: false,
      });
    } finally {
      spy.mockRestore();
    }
    expect(await row(tenant, repo.id)).toEqual(before);
    expect(await eventsOf(t.db, tenant.id, "repository.claude_md_checked")).toHaveLength(0);
    expect(t.claudeMdQueue.jobs.length).toBe(queued);
  });

  it("modo content: sem conteúdo validado → matchesValidated nulo; limite de tamanho; sem acesso → 404", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const legacy = await linkOk(tenant, "Pagamentos", "acme/legacy");
    const crm = await linkOk(tenant, "CRM", "acme/web");
    const token = tenant.users.devPag!.token;
    expect((await check(legacy.id, token, { content: paymentsContent() })).body).toMatchObject({
      status: "valid",
      matchesValidated: null,
    });
    // O repositório continua "ausente": o que vale é o que o servidor leu do branch padrão.
    expect((await row(tenant, legacy.id))?.claudeMdStatus).toBe("missing");
    expect((await check(legacy.id, token, { content: "x".repeat(200_000) })).status).toBe(200);
    expect((await check(legacy.id, token, { content: "x".repeat(200_001) })).status).toBe(400);
    // Acima do limite do corpo JSON da API: 413, antes da validação.
    expect((await check(legacy.id, token, { content: "x".repeat(1_100_000) })).body).toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
    });
    expect((await check(crm.id, token, { content: "# x" })).status).toBe(404);
  });

  it("a resposta traz as versões de regra em conflito; arquivo removido resolve os achados", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const repo = await linkOk(tenant, "Pagamentos", "acme/payments");
    const versionId = await finding(tenant, repo.id);
    const token = tenant.users.admin!.token;
    expect((await check(repo.id, token)).body).toMatchObject({
      status: "valid",
      conflictingRuleVersionIds: [versionId],
    });
    expect((await check(repo.id, token, { content: "# x" })).body).toMatchObject({
      conflictingRuleVersionIds: [versionId],
    });

    const state = t.integrations.state;
    const previousHead = state.branchHeads.get("acme/payments@main")!;
    // Commit novo sem o arquivo.
    state.branchHeads.set("acme/payments@main", "d".repeat(40));
    try {
      expect((await check(repo.id, token)).body).toMatchObject({
        status: "missing",
        conflictingRuleVersionIds: [],
      });
      expect(await openFindings(tenant, repo.id)).toEqual([]);
      expect((await row(tenant, repo.id))?.claudeMdContentSha256).toBeNull();
    } finally {
      state.branchHeads.set("acme/payments@main", previousHead);
    }
  });

  it("desvincular resolve os achados do repositório", async () => {
    const tenant = await newTenant();
    await connectGithub(tenant);
    const repo = await linkOk(tenant, "Pagamentos", "acme/payments");
    await finding(tenant, repo.id);
    expect(await openFindings(tenant, repo.id)).toHaveLength(1);
    const res = await call(t.baseUrl, "DELETE", `/repositories/${repo.id}`, {
      token: tenant.users.admin!.token,
    });
    expect(res.status).toBe(204);
    expect(await openFindings(tenant, repo.id)).toEqual([]);
  });
});
