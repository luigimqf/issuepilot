// Feature 010 (RF-015, RF-016): listar, ver e acompanhar tarefas, e revalidar a Definition of Ready.
// A entrada na pipeline roda no worker (ADR-0013): aqui a fila é simulada (`FakeWorkflowQueue`) e o teste
// diz o que o "worker" respondeu. A regra da entrada é testada em apps/worker/tests/issue-intake.test.ts.
import {
  GATE_AGENTS,
  ISSUE_INTAKE_MESSAGES,
  ISSUE_STATES,
  issueDetailSchema,
  issueListSchema,
  issueNextStep,
  issueSchema,
  issueStatusSchema,
  type IssueState,
} from "@issue-pilot/contracts";
import { issuesRepo } from "@issue-pilot/db";
import { FAKE_GITHUB_REPOSITORIES } from "@issue-pilot/integrations";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  issueCliToken,
  oauthCallback,
  seedIssue,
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

beforeEach(() => {
  t.workflowQueue.issueIntakes.length = 0;
  t.workflowQueue.assignedIntakes.length = 0;
  t.workflowQueue.issueIntakeResult = { status: "ok" };
  t.workflowQueue.assignedIntakeResult = { status: "ok" };
  t.workflowQueue.onIssueIntake = undefined;
  t.workflowQueue.onAssignedIntake = undefined;
});

const newTenant = (name = "Acme") =>
  seedTenant(t.db, {
    name,
    projects: ["Pagamentos", "CRM"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      dev: { roles: [{ roleKey: "developer" }] },
      devPag: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
      devCrm: { roles: [{ roleKey: "developer", project: "CRM" }] },
      po: { roles: [{ roleKey: "po" }] },
      auditor: { roles: [{ roleKey: "auditor" }] },
    },
  });

const get = (path: string, token: string) => call(t.baseUrl, "GET", path, { token });
const keys = (body: unknown) =>
  issueListSchema
    .parse(body)
    .data.map((issue) => issue.key)
    .sort();

describe("GET /issues", () => {
  async function seeded() {
    const acme = await newTenant();
    const mine = { assigneeUserId: acme.users.dev!.id };
    const issues = {
      readyBug: await seedIssue(t.db, acme, "Pagamentos", "ready", {
        ...mine,
        issueType: "bug",
        priority: "High",
      }),
      readyFeature: await seedIssue(t.db, acme, "Pagamentos", "ready", mine),
      needsInfoBug: await seedIssue(t.db, acme, "Pagamentos", "needs_info", {
        ...mine,
        issueType: "bug",
        dorResult: "missing_fields",
        dorMissingFields: ["Critérios de aceite"],
      }),
      crmBug: await seedIssue(t.db, acme, "CRM", "ready", { ...mine, issueType: "bug" }),
      ofOther: await seedIssue(t.db, acme, "Pagamentos", "ready", {
        assigneeUserId: acme.users.devPag!.id,
        issueType: "bug",
      }),
      unassigned: await seedIssue(t.db, acme, "CRM", "spec_review"),
    };
    return { acme, issues };
  }

  it("por padrão, só as tarefas atribuídas a mim, com o responsável e a DoR", async () => {
    const { acme, issues } = await seeded();
    const res = await get("/issues", acme.users.dev!.token);
    expect(res.status).toBe(200);
    const list = issueListSchema.parse(res.body);
    expect(keys(res.body)).toEqual(
      [issues.readyBug, issues.readyFeature, issues.needsInfoBug, issues.crmBug]
        .map((issue) => issue.externalKey)
        .sort(),
    );
    expect(list.meta).toEqual({ page: 1, pageSize: 20, total: 4 });
    expect(list.sync).toEqual({ status: "ok" });
    const bug = list.data.find((issue) => issue.key === issues.readyBug.externalKey)!;
    expect(bug).toMatchObject({
      id: issues.readyBug.id,
      projectId: acme.projects.Pagamentos,
      type: "bug",
      priority: "High",
      state: "ready",
      externallyUpdatedSinceSpec: false,
      assignee: { id: acme.users.dev!.id, email: acme.users.dev!.email },
    });
    expect(bug.assignee).not.toHaveProperty("roleAssignments");
    const incomplete = list.data.find((issue) => issue.key === issues.needsInfoBug.externalKey)!;
    expect(incomplete).toMatchObject({
      dorResult: "missing_fields",
      dorMissingFields: ["Critérios de aceite"],
    });
  });

  it("filtros de estado e de tipo (listas separadas por vírgula), sozinhos e combinados", async () => {
    const { acme, issues } = await seeded();
    const token = acme.users.dev!.token;
    expect(keys((await get("/issues?state=ready&type=bug", token)).body)).toEqual(
      [issues.readyBug.externalKey, issues.crmBug.externalKey].sort(),
    );
    expect(keys((await get("/issues?state=ready,needs_info&type=bug", token)).body)).toEqual(
      [issues.readyBug, issues.needsInfoBug, issues.crmBug].map((i) => i.externalKey).sort(),
    );
    expect(keys((await get("/issues?type=feature", token)).body)).toEqual([
      issues.readyFeature.externalKey,
    ]);
    expect(keys((await get(`/issues?projectId=${acme.projects.CRM}`, token)).body)).toEqual([
      issues.crmBug.externalKey,
    ]);
    expect(keys((await get("/issues?state=done", token)).body)).toEqual([]);
  });

  it.each(["state=pronto", "type=epic", "assignee=todos", "projectId=abc", "pageSize=0", "state="])(
    "filtro inválido (%s): 400",
    async (query) => {
      const { acme } = await seeded();
      const res = await get(`/issues?${query}`, acme.users.dev!.token);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(t.workflowQueue.assignedIntakes).toEqual([]);
    },
  );

  it("assignee=any: todas as tarefas dos projetos em que tenho papel, sem pedir a importação", async () => {
    const { acme, issues } = await seeded();
    const all = Object.values(issues)
      .map((issue) => issue.externalKey)
      .sort();
    // Papel no tenant inteiro: todos os projetos (qualquer papel serve: a leitura não exige permissão).
    for (const user of ["dev", "admin", "po", "auditor"]) {
      const res = await get("/issues?assignee=any&pageSize=100", acme.users[user]!.token);
      expect(keys(res.body), user).toEqual(all);
      expect(issueListSchema.parse(res.body).sync).toEqual({ status: "skipped" });
    }
    expect(t.workflowQueue.assignedIntakes).toEqual([]);
    // Papel só num projeto: só as dele.
    expect(keys((await get("/issues?assignee=any", acme.users.devCrm!.token)).body)).toEqual(
      [issues.crmBug.externalKey, issues.unassigned.externalKey].sort(),
    );
    // Filtrar por um projeto sem acesso não mostra nada.
    expect(
      keys(
        (
          await get(
            `/issues?assignee=any&projectId=${acme.projects.Pagamentos}`,
            acme.users.devCrm!.token,
          )
        ).body,
      ),
    ).toEqual([]);
  });

  it("papel só num projeto: tarefa atribuída a mim em outro projeto não aparece", async () => {
    const acme = await newTenant();
    const mine = { assigneeUserId: acme.users.devPag!.id };
    const visible = await seedIssue(t.db, acme, "Pagamentos", "ready", mine);
    await seedIssue(t.db, acme, "CRM", "ready", mine);
    expect(keys((await get("/issues", acme.users.devPag!.token)).body)).toEqual([
      visible.externalKey,
    ]);
  });

  it("paginação sem repetir tarefa entre as páginas", async () => {
    const acme = await newTenant();
    const mine = { assigneeUserId: acme.users.dev!.id };
    const all: string[] = [];
    for (let i = 0; i < 5; i++) {
      all.push((await seedIssue(t.db, acme, "Pagamentos", "ready", mine)).externalKey);
    }
    const token = acme.users.dev!.token;
    const first = issueListSchema.parse((await get("/issues?pageSize=2", token)).body);
    const second = issueListSchema.parse((await get("/issues?pageSize=2&page=2", token)).body);
    const third = issueListSchema.parse((await get("/issues?pageSize=2&page=3", token)).body);
    expect(first.meta).toEqual({ page: 1, pageSize: 2, total: 5 });
    expect([first, second, third].map((page) => page.data.length)).toEqual([2, 2, 1]);
    expect([...first.data, ...second.data, ...third.data].map((issue) => issue.key).sort()).toEqual(
      all.sort(),
    );
  });

  it("assignee=me pede a importação ao worker antes de ler o banco, e a lista já traz o que ele gravou", async () => {
    const acme = await newTenant();
    const dev = acme.users.dev!;
    t.workflowQueue.onAssignedIntake = async () => {
      await seedIssue(t.db, acme, "Pagamentos", "ready", {
        assigneeUserId: dev.id,
        externalKey: "PAG-777777",
      });
    };
    const res = await get("/issues", dev.token);
    expect(t.workflowQueue.assignedIntakes).toEqual([{ tenantId: acme.id, userId: dev.id }]);
    expect(keys(res.body)).toEqual(["PAG-777777"]);
  });

  it("a importação só é pedida na primeira página; as seguintes só leem o banco", async () => {
    const acme = await newTenant();
    const token = acme.users.dev!.token;
    const second = issueListSchema.parse((await get("/issues?page=2", token)).body);
    expect(second.sync).toEqual({ status: "skipped" });
    expect(t.workflowQueue.assignedIntakes).toEqual([]);
    await get("/issues?page=1", token);
    expect(t.workflowQueue.assignedIntakes).toHaveLength(1);
  });

  it.each(["account_not_linked", "tracker_unavailable", "timeout"] as const)(
    "importação que não aconteceu (%s): a lista sai do banco, com o motivo em sync",
    async (status) => {
      const acme = await newTenant();
      const issue = await seedIssue(t.db, acme, "Pagamentos", "ready", {
        assigneeUserId: acme.users.dev!.id,
      });
      t.workflowQueue.assignedIntakeResult = { status };
      const res = await get("/issues", acme.users.dev!.token);
      expect(res.status).toBe(200);
      expect(issueListSchema.parse(res.body).sync).toEqual({ status });
      expect(keys(res.body)).toEqual([issue.externalKey]);
    },
  );

  it("outro tenant não aparece, nem com a mesma chave; sem login, 401", async () => {
    const [acme, globex] = [await newTenant(), await newTenant("Globex")];
    await seedIssue(t.db, globex, "Pagamentos", "ready", {
      assigneeUserId: globex.users.dev!.id,
      externalKey: "GLX-1",
    });
    const mine = await seedIssue(t.db, acme, "Pagamentos", "ready", {
      assigneeUserId: acme.users.dev!.id,
    });
    expect(
      keys((await get("/issues?assignee=any&pageSize=100", acme.users.admin!.token)).body),
    ).toEqual([mine.externalKey]);
    expect((await call(t.baseUrl, "GET", "/issues")).status).toBe(401);
  });

  it("token de CLI lista como a sessão do console", async () => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", "ready", {
      assigneeUserId: acme.users.dev!.id,
    });
    const cli = await issueCliToken(t.baseUrl, acme.users.dev!.token);
    const res = await get("/issues", cli.token);
    expect(res.status).toBe(200);
    expect(keys(res.body)).toEqual([issue.externalKey]);
  });
});

describe("GET /issues/{issueKey}", () => {
  it("a tarefa com spec, feedback e PR vazios (chegam com as features 011, 012 e 014)", async () => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", "spec_review", {
      assigneeUserId: acme.users.dev!.id,
      priority: "Medium",
    });
    const res = await get(`/issues/${issue.externalKey}`, acme.users.dev!.token);
    expect(res.status).toBe(200);
    expect(issueDetailSchema.parse(res.body)).toMatchObject({
      id: issue.id,
      key: issue.externalKey,
      title: issue.title,
      state: "spec_review",
      priority: "Medium",
      assignee: { id: acme.users.dev!.id },
      spec: null,
      feedback: [],
      pullRequest: null,
    });
  });

  it("qualquer papel no projeto vê; tarefa de outro projeto, de outro tenant ou inexistente: 404", async () => {
    const [acme, globex] = [await newTenant(), await newTenant("Globex")];
    const issue = await seedIssue(t.db, acme, "Pagamentos", "ready");
    const path = `/issues/${issue.externalKey}`;
    for (const user of ["admin", "dev", "devPag", "po", "auditor"]) {
      expect((await get(path, acme.users[user]!.token)).status, user).toBe(200);
    }
    const notFound = { code: "NOT_FOUND", message: ISSUE_INTAKE_MESSAGES.notFound };
    for (const [token, target] of [
      [acme.users.devCrm!.token, path],
      [globex.users.admin!.token, path],
      [acme.users.dev!.token, "/issues/PAG-99999999"],
    ] as const) {
      const res = await get(target, token);
      expect(res.status).toBe(404);
      expect(res.body).toEqual(notFound);
    }
    expect((await get("/issues/pag-1", acme.users.dev!.token)).status).toBe(400);
    expect((await call(t.baseUrl, "GET", path)).status).toBe(401);
  });
});

describe("GET /issues/{issueKey}/status", () => {
  it.each([...ISSUE_STATES])("próximo passo em %s", async (state) => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", state as IssueState, {
      dorResult: state === "needs_info" ? "missing_fields" : "passed",
      dorMissingFields: state === "needs_info" ? ["Critérios de aceite"] : [],
    });
    const res = await get(`/issues/${issue.externalKey}/status`, acme.users.dev!.token);
    expect(res.status).toBe(200);
    const status = issueStatusSchema.parse(res.body);
    expect(status.nextStep).toBe(
      issueNextStep({
        key: issue.externalKey,
        state: state as IssueState,
        type: "feature",
        dorResult: issue.dorResult,
        dorMissingFields: issue.dorMissingFields,
      }),
    );
    expect(status).toMatchObject({
      key: issue.externalKey,
      state,
      gateIteration: 0,
      gateIterationLimit: 3,
      branchName: null,
      pendingGates: state === "quality_check" ? [...GATE_AGENTS] : [],
      lastGateRuns: [],
      notices: [],
      blockingHealthChecks: [],
    });
    const checkpoint =
      { spec_review: "plan", impl_review: "implementation", pr_draft: "pull_request" }[
        state as string
      ] ?? null;
    expect(status.checkpoint ?? null).toBe(checkpoint);
  });

  it("textos da spec: spec_review, needs_info com campos e sem template", async () => {
    const acme = await newTenant();
    const token = acme.users.dev!.token;
    const review = await seedIssue(t.db, acme, "Pagamentos", "spec_review");
    expect((await get(`/issues/${review.externalKey}/status`, token)).body).toMatchObject({
      nextStep: `Revise a spec e rode /issue-pilot:approve --id ${review.externalKey} ou /issue-pilot:feedback --id ${review.externalKey} "...".`,
    });
    const missing = await seedIssue(t.db, acme, "Pagamentos", "needs_info", {
      dorResult: "missing_fields",
      dorMissingFields: ["Contexto", "Critérios de aceite"],
    });
    expect((await get(`/issues/${missing.externalKey}/status`, token)).body).toMatchObject({
      nextStep:
        "Aguarde o PO completar a tarefa no Jira. Faltam os campos: Contexto, Critérios de aceite.",
    });
    const noTemplate = await seedIssue(t.db, acme, "Pagamentos", "needs_info", {
      issueType: "spike",
      dorResult: "no_template",
    });
    expect((await get(`/issues/${noTemplate.externalKey}/status`, token)).body).toMatchObject({
      nextStep:
        "Não há template configurado para Spike. Fale com o PO responsável pelos templates.",
    });
  });

  it("sincronização pendente com o Jira: aviso da spec 009; sincronizada ou falha, sem aviso", async () => {
    const acme = await newTenant();
    const token = acme.users.dev!.token;
    const pending = await seedIssue(t.db, acme, "Pagamentos", "ready", {
      externalSyncStatus: "pending",
    });
    expect((await get(`/issues/${pending.externalKey}/status`, token)).body).toMatchObject({
      notices: ["O status no Jira ainda está sendo atualizado."],
    });
    const failed = await seedIssue(t.db, acme, "Pagamentos", "ready", {
      externalSyncStatus: "failed",
    });
    expect((await get(`/issues/${failed.externalKey}/status`, token)).body).toMatchObject({
      notices: [],
    });
  });

  it("pendências bloqueantes: as do projeto inteiro (as do tenant uma vez, as de cada repositório com o id dele)", async () => {
    const acme = await newTenant();
    const admin = acme.users.admin!.token;
    // GitHub conectado (para vincular) e Jira não; sem perfil do projeto (falta o comando de testes).
    const started = await startOAuth(t.baseUrl, admin, "github");
    const back = await oauthCallback(
      t.baseUrl,
      "github",
      Object.fromEntries(started.url.searchParams),
      started.cookie,
    );
    expect(back.status).toBe(302);
    // acme/legacy não tem CLAUDE.md; acme/web tem, sem a seção "Exemplos de referência".
    const repositoryIds: Record<string, string> = {};
    for (const fullName of ["acme/legacy", "acme/web"]) {
      const externalId = FAKE_GITHUB_REPOSITORIES.find((repo) => repo.fullName === fullName)!.id;
      const linked = await call<{ id: string }>(
        t.baseUrl,
        "POST",
        `/projects/${acme.projects.Pagamentos}/repositories`,
        { token: admin, body: { externalId } },
      );
      expect(linked.status, JSON.stringify(linked.body)).toBe(201);
      repositoryIds[fullName] = linked.body.id;
    }
    const issue = await seedIssue(t.db, acme, "Pagamentos", "ready");
    const res = await get(`/issues/${issue.externalKey}/status`, acme.users.dev!.token);
    expect(res.status).toBe(200);
    const checks = issueStatusSchema.parse(res.body).blockingHealthChecks ?? [];
    const items = checks.map((check) => `${check.key}@${check.repositoryId ?? "-"}`);
    const [legacy, web] = [repositoryIds["acme/legacy"], repositoryIds["acme/web"]];
    expect(items).toEqual(
      expect.arrayContaining([
        "integrations.issue_tracker_connected@-",
        `claude_md.present@${legacy}`,
        `claude_md.sections@${web}`,
        // O comando de testes falta nos dois: um item por repositório, cada um com o seu id.
        `project_profile.test_command@${legacy}`,
        `project_profile.test_command@${web}`,
      ]),
    );
    expect(new Set(items).size).toBe(items.length);
    expect(checks.every((check) => check.blocking && check.status !== "ok")).toBe(true);
    const priorities = checks.map((check) => check.priority);
    expect(priorities).toEqual([...priorities].sort((a, b) => a - b));
    // Os mesmos itens bloqueantes pendentes da saúde do projeto (GET /config-health?projectId=).
    const report = await get(`/config-health?projectId=${acme.projects.Pagamentos}`, admin);
    expect(report.status).toBe(200);
    const fromHealth = (report.body as { checks: typeof checks }).checks
      .filter((check) => check.blocking && check.status !== "ok")
      .map((check) => `${check.key}@${check.repositoryId ?? "-"}`);
    expect([...items].sort()).toEqual([...fromHealth].sort());
  });

  it("mesma regra de acesso do detalhe: 404 fora do projeto e em outro tenant", async () => {
    const [acme, globex] = [await newTenant(), await newTenant("Globex")];
    const issue = await seedIssue(t.db, acme, "Pagamentos", "ready");
    const path = `/issues/${issue.externalKey}/status`;
    expect((await get(path, acme.users.auditor!.token)).status).toBe(200);
    for (const token of [acme.users.devCrm!.token, globex.users.dev!.token]) {
      const res = await get(path, token);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ code: "NOT_FOUND", message: "Tarefa não encontrada." });
    }
    expect((await call(t.baseUrl, "GET", path)).status).toBe(401);
  });
});

describe("POST /issues/{issueKey}/dor-validation", () => {
  const validate = (key: string, token: string) =>
    call(t.baseUrl, "POST", `/issues/${key}/dor-validation`, { token });

  /** O "worker" completa a tarefa: passa a DoR e a leva a `ready`. */
  const workerPromotes = (acme: SeededTenant, issueId: string) => async () => {
    await t.db.withTenant(acme.id, async (tx) => {
      const issue = (await issuesRepo.findById(tx, issueId))!;
      await issuesRepo.applyTransition(tx, {
        issue,
        to: "ready",
        effects: {},
        actor: { actorType: "system", actorId: "worker:issue.intake" },
        payload: { trigger: "dor" },
      });
      await issuesRepo.updateMirror(tx, issueId, { dorResult: "passed", dorMissingFields: [] });
    });
  };

  it("pede a revalidação ao worker e devolve a tarefa como ficou", async () => {
    const acme = await newTenant();
    const issue = await seedIssue(t.db, acme, "Pagamentos", "needs_info", {
      dorResult: "missing_fields",
      dorMissingFields: ["Critérios de aceite"],
    });
    t.workflowQueue.onIssueIntake = workerPromotes(acme, issue.id);
    const res = await validate(issue.externalKey, acme.users.dev!.token);
    expect(res.status).toBe(200);
    expect(issueSchema.parse(res.body)).toMatchObject({
      id: issue.id,
      state: "ready",
      dorResult: "passed",
      dorMissingFields: [],
    });
    expect(t.workflowQueue.issueIntakes).toEqual([
      { tenantId: acme.id, issueKey: issue.externalKey },
    ]);
  });

  it.each(ISSUE_STATES.filter((state) => state !== "needs_info" && state !== "ready"))(
    "tarefa em %s: 409, sem chamar o worker",
    async (state) => {
      const acme = await newTenant();
      const issue = await seedIssue(t.db, acme, "Pagamentos", state as IssueState);
      const res = await validate(issue.externalKey, acme.users.dev!.token);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        code: "CONFLICT",
        message: ISSUE_INTAKE_MESSAGES.notRevalidable,
      });
      expect(t.workflowQueue.issueIntakes).toEqual([]);
    },
  );

  it("permissão: 403 sem pipeline.execute (em lugar nenhum ou neste projeto); 404 fora do projeto", async () => {
    const [acme, globex] = [await newTenant(), await newTenant("Globex")];
    const issue = await seedIssue(t.db, acme, "Pagamentos", "ready");
    for (const user of ["admin", "po", "auditor"]) {
      expect((await validate(issue.externalKey, acme.users[user]!.token)).status, user).toBe(403);
    }
    // Developer só do CRM não enxerga a tarefa de Pagamentos.
    for (const token of [acme.users.devCrm!.token, globex.users.dev!.token]) {
      const res = await validate(issue.externalKey, token);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ code: "NOT_FOUND", message: "Tarefa não encontrada." });
    }
    expect((await validate("PAG-99999999", acme.users.dev!.token)).status).toBe(404);
    expect(
      (await call(t.baseUrl, "POST", `/issues/${issue.externalKey}/dor-validation`)).status,
    ).toBe(401);
    expect(t.workflowQueue.issueIntakes).toEqual([]);
    expect((await validate(issue.externalKey, acme.users.devPag!.token)).status).toBe(200);
  });

  it.each(["timeout", "tracker_unavailable", "not_found"] as const)(
    "worker respondeu %s: 503 com o texto de tentar de novo",
    async (status) => {
      const acme = await newTenant();
      const issue = await seedIssue(t.db, acme, "Pagamentos", "ready");
      t.workflowQueue.issueIntakeResult = { status };
      const res = await validate(issue.externalKey, acme.users.dev!.token);
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        code: "SERVICE_UNAVAILABLE",
        message: ISSUE_INTAKE_MESSAGES.revalidationUnavailable,
      });
    },
  );
});
