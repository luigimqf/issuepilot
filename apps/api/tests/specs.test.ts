// Feature 011 (RF-017): contexto da spec, leitura da spec e a tarefa com a spec.
// O worker é simulado (`FakeWorkflowQueue`): o teste diz o que ele leu no Jira. O job do contexto é testado em
// apps/worker/tests/issue-context.test.ts.
import {
  ISSUE_INTAKE_MESSAGES,
  issueContextSchema,
  issueDetailSchema,
  issueStatusSchema,
  specSchema,
} from "@issue-pilot/contracts";
import { issuesRepo } from "@issue-pilot/db";
import { SECRET_PLACEHOLDER } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, createTestApp, issueCliToken, seedIssue, type TestApp } from "./helpers.js";
import {
  createRule,
  DESCRIPTION,
  healthyTenant,
  linkRepository,
  ok,
  regenerate,
  resetQueue,
  reviewed,
  save,
  task,
  versionBody,
} from "./spec-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetQueue(t));

const context = (key: string, token: string, query: string) =>
  call(t.baseUrl, "GET", `/issues/${key}/context${query}`, { token });

describe("GET /issues/{issueKey}/context", () => {
  it("devolve a tarefa lida no tracker, o template, as regras efetivas, os perfis, o repositório e a spec", async () => {
    const f = await healthyTenant(t);
    const issue = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    const comments = [
      { author: "PO Bia", body: "O prazo mudou.", createdAt: "2026-12-10T12:00:00.000Z" },
    ];
    t.workflowQueue.issueContextResult = { status: "ok", description: DESCRIPTION, comments };
    const res = await context(issue.externalKey, f.dev, `?repositoryId=${f.repositoryId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = issueContextSchema.parse(res.body);
    expect(body.issue).toMatchObject({ key: issue.externalKey, state: "ready" });
    expect(body.untrustedContent).toEqual({
      description: DESCRIPTION,
      // As seções pelos rótulos do template; "Regras de negócio" não está na descrição.
      fields: {
        Contexto: "O cliente quer pagar com Pix.",
        "Critérios de aceite": "- Gera o QR Code.\n- Libera o pedido.",
      },
      comments,
    });
    expect(body.template).toMatchObject({ issueType: "feature" });
    expect(body.rules.map((rule) => rule.currentVersionId)).toEqual([f.ruleVersionId]);
    expect(body.projectProfile).toMatchObject({
      testCommand: "pnpm test",
      branchConvention: "feat/{issueKey}",
    });
    expect(body.repository).toMatchObject({ id: f.repositoryId, fullName: "acme/payments" });
    expect(body.currentSpec).toBeNull();
    expect(body.pendingDelta).toEqual([]);
    expect(t.workflowQueue.issueContexts).toEqual([{ tenantId: f.tenant.id, issueId: issue.id }]);
  });

  it("o perfil é o efetivo do repositório: o próprio substitui a parte técnica; as convenções são as do projeto", async () => {
    const f = await healthyTenant(t);
    const issue = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    await ok(
      call(t.baseUrl, "PUT", `/repositories/${f.repositoryId}/profile`, {
        token: f.admin,
        body: { stack: "Go 1.23", testCommand: "go test ./..." },
      }),
    );
    const body = issueContextSchema.parse(
      (await context(issue.externalKey, f.dev, `?repositoryId=${f.repositoryId}`)).body,
    );
    expect(body.projectProfile).toMatchObject({
      stack: "Go 1.23",
      testCommand: "go test ./...",
      // Campo em branco no perfil próprio não herda do projeto.
      lintCommand: null,
      branchConvention: "feat/{issueKey}",
      commitConvention: "Conventional Commits",
    });
  });

  it("sem template para o tipo: template nulo e nenhum campo", async () => {
    const f = await healthyTenant(t);
    const issue = await seedIssue(t.db, f.tenant, "Pagamentos", "ready", { issueType: "spike" });
    const body = issueContextSchema.parse(
      (await context(issue.externalKey, f.dev, `?repositoryId=${f.repositoryId}`)).body,
    );
    expect(body.template).toBeNull();
    expect(body.untrustedContent.fields).toEqual({});
    expect(body.untrustedContent.description).toBe(DESCRIPTION);
  });

  it("textos do tenant saem sem segredos (regras); o conteúdo do tracker já vem redigido do worker", async () => {
    const f = await healthyTenant(t);
    const secret = "ghp_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ";
    await createRule(t, f.tenant, "Regra com segredo", "warning", `Use o token ${secret} no CI.`);
    const issue = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    const res = await context(issue.externalKey, f.dev, `?repositoryId=${f.repositoryId}`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(secret);
    expect(JSON.stringify(res.body)).toContain(SECRET_PLACEHOLDER);
  });

  it("com spec: devolve a versão atual e o delta pendente (tarefas pending e invalidated)", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f, 1);
    await regenerate(t, f, issue.externalKey);
    await ok(
      save(
        t,
        f,
        issue.externalKey,
        versionBody(f, {
          baseVersion: 1,
          planTasks: [{ code: "T-2", action: "invalidate" }, task("T-3", ["AC-2"])],
        }),
      ),
      201,
    );
    const body = issueContextSchema.parse(
      (await context(issue.externalKey, f.dev, `?repositoryId=${f.repositoryId}`)).body,
    );
    expect(body.currentSpec).toMatchObject({ currentVersion: 2 });
    expect(body.pendingDelta.map((item) => [item.code, item.status])).toEqual([
      ["T-1", "pending"],
      ["T-2", "invalidated"],
      ["T-3", "pending"],
    ]);
  });

  it("401 sem credencial; 403 sem pipeline.execute; 404 para tarefa ou repositório que o usuário não enxerga", async () => {
    const f = await healthyTenant(t);
    const issue = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    const query = `?repositoryId=${f.repositoryId}`;
    const anonymous = await call(t.baseUrl, "GET", `/issues/${issue.externalKey}/context${query}`);
    expect(anonymous.status).toBe(401);
    for (const who of ["po", "auditor"]) {
      const res = await context(issue.externalKey, f.tenant.users[who]!.token, query);
      expect(res.status, who).toBe(403);
    }
    // Developer só do CRM: a tarefa de Pagamentos não existe para ele.
    const hidden = await context(issue.externalKey, f.tenant.users.devCrm!.token, query);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toMatchObject({ message: ISSUE_INTAKE_MESSAGES.notFound });
    expect((await context("PAG-999999", f.dev, query)).status).toBe(404);
    expect((await context(issue.externalKey, f.dev, `?repositoryId=${uuidv7()}`)).status).toBe(404);
    // Outro tenant não enxerga a tarefa nem o repositório.
    const other = await healthyTenant(t);
    const foreign = await context(
      issue.externalKey,
      other.dev,
      `?repositoryId=${other.repositoryId}`,
    );
    expect(foreign.status).toBe(404);
    expect(
      (await context(issue.externalKey, f.dev, `?repositoryId=${other.repositoryId}`)).status,
    ).toBe(404);
    expect(t.workflowQueue.issueContexts).toEqual([]);
  });

  it("400 sem o repositório; 409 quando o repositório é de outro projeto", async () => {
    const f = await healthyTenant(t);
    const issue = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    expect((await context(issue.externalKey, f.dev, "")).status).toBe(400);
    expect((await context(issue.externalKey, f.dev, "?repositoryId=abc")).status).toBe(400);
    const crmRepository = await linkRepository(t, f.tenant, "CRM", "acme/checkout");
    const res = await context(issue.externalKey, f.dev, `?repositoryId=${crmRepository}`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: "CONFLICT",
      message: `O repositório local não pertence ao projeto da tarefa ${issue.externalKey}.`,
    });
    expect(t.workflowQueue.issueContexts).toEqual([]);
  });

  it("422 CONFIG_INCOMPLETE com as pendências bloqueantes, sem ler o Jira; inclui a versão do plugin", async () => {
    const f = await healthyTenant(t);
    // acme/legacy não tem CLAUDE.md.
    const legacy = await linkRepository(t, f.tenant, "Pagamentos", "acme/legacy");
    const issue = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    type Refusal = { code: string; message: string; checks: Array<{ key: string }> };
    const res = await call<Refusal>(
      t.baseUrl,
      "GET",
      `/issues/${issue.externalKey}/context?repositoryId=${legacy}`,
      { token: f.dev },
    );
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("CONFIG_INCOMPLETE");
    expect(res.body.message).toBe(
      "Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver.",
    );
    expect(res.body.checks.map((check) => check.key)).toContain("claude_md.present");
    expect(t.workflowQueue.issueContexts).toEqual([]);
    // Repositório sem pendência, mas plugin abaixo da versão mínima.
    const old = await call<Refusal>(
      t.baseUrl,
      "GET",
      `/issues/${issue.externalKey}/context?repositoryId=${f.repositoryId}&pluginVersion=0.0.1`,
      { token: f.dev },
    );
    expect(old.status).toBe(422);
    expect(old.body.checks.map((check) => check.key)).toEqual(["plugin.version"]);
    expect(t.workflowQueue.issueContexts).toEqual([]);
  });

  it("503 quando o worker não leu a tarefa (Jira fora ou prazo); 404 se ela não existe mais no Jira", async () => {
    const f = await healthyTenant(t);
    const issue = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    const query = `?repositoryId=${f.repositoryId}`;
    for (const status of ["tracker_unavailable", "timeout"] as const) {
      t.workflowQueue.issueContextResult = { status };
      const res = await context(issue.externalKey, f.dev, query);
      expect(res.status, status).toBe(503);
      expect(res.body).toEqual({
        code: "SERVICE_UNAVAILABLE",
        message: "Não foi possível ler a tarefa no Jira agora. Tente de novo em instantes.",
      });
    }
    t.workflowQueue.issueContextResult = { status: "not_found" };
    const gone = await context(issue.externalKey, f.dev, query);
    expect(gone.status).toBe(404);
    expect(gone.body).toMatchObject({ message: ISSUE_INTAKE_MESSAGES.notFound });
  });

  it("serve em qualquer estado da tarefa e aceita token de CLI com o header do agente", async () => {
    const f = await healthyTenant(t);
    const issue = await seedIssue(t.db, f.tenant, "Pagamentos", "implementing");
    const cli = await issueCliToken(t.baseUrl, f.dev);
    const res = await call(
      t.baseUrl,
      "GET",
      `/issues/${issue.externalKey}/context?repositoryId=${f.repositoryId}&pluginVersion=9.9.9`,
      { token: cli.token, headers: { "x-issue-pilot-agent": "spec-writer" } },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});

describe("GET /issues/{issueKey}/spec e /spec/versions/{version}", () => {
  const read = (path: string, token?: string) => call(t.baseUrl, "GET", path, { token });

  it("quem enxerga o projeto lê a spec e as versões; fora dele, 404; sem spec ou sem a versão, 404", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f, 2);
    const key = issue.externalKey;
    for (const who of ["dev", "po", "auditor"]) {
      const res = await read(`/issues/${key}/spec`, f.tenant.users[who]!.token);
      expect(res.status, who).toBe(200);
      expect(specSchema.parse(res.body).currentVersion).toBe(2);
    }
    const hidden = await read(`/issues/${key}/spec`, f.tenant.users.devCrm!.token);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toMatchObject({ message: ISSUE_INTAKE_MESSAGES.notFound });
    expect((await read(`/issues/${key}/spec`)).status).toBe(401);
    expect((await read(`/issues/${key}/spec/versions/1`, f.dev)).status).toBe(200);
    expect(
      (await read(`/issues/${key}/spec/versions/1`, f.tenant.users.devCrm!.token)).status,
    ).toBe(404);
    expect((await read(`/issues/${key}/spec/versions/3`, f.dev)).status).toBe(404);
    for (const version of ["0", "abc", "1.5"]) {
      expect((await read(`/issues/${key}/spec/versions/${version}`, f.dev)).status, version).toBe(
        400,
      );
    }
    const bare = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    expect((await read(`/issues/${bare.externalKey}/spec`, f.dev)).status).toBe(404);
    expect((await read(`/issues/${bare.externalKey}/spec/versions/1`, f.dev)).status).toBe(404);
  });
});

describe("leitura da tarefa com a spec (feature 010 × 011)", () => {
  it("GET /issues/{key} traz a spec atual; sem spec, nulo", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f, 1);
    const detail = issueDetailSchema.parse(
      await ok(call(t.baseUrl, "GET", `/issues/${issue.externalKey}`, { token: f.dev })),
    );
    expect(detail.spec).toMatchObject({ currentVersion: 1, approvedVersion: null });
    expect(detail.spec!.planTasks).toHaveLength(2);
    const bare = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    const withoutSpec = issueDetailSchema.parse(
      await ok(call(t.baseUrl, "GET", `/issues/${bare.externalKey}`, { token: f.dev })),
    );
    expect(withoutSpec.spec).toBeNull();
  });

  it("tarefa editada no Jira depois da versão atual: externallyUpdatedSinceSpec e o aviso no status", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f, 1);
    const key = issue.externalKey;
    const notice =
      "A tarefa foi alterada no Jira depois da spec v1. Considere regenerar com /issue-pilot:spec.";
    const read = async () => ({
      detail: issueDetailSchema.parse(
        await ok(call(t.baseUrl, "GET", `/issues/${key}`, { token: f.dev })),
      ),
      status: issueStatusSchema.parse(
        await ok(call(t.baseUrl, "GET", `/issues/${key}/status`, { token: f.dev })),
      ),
      list: await ok(
        call<{ data: Array<{ key: string; externallyUpdatedSinceSpec: boolean }> }>(
          t.baseUrl,
          "GET",
          `/issues?assignee=any&state=spec_review&projectId=${f.projectId}&pageSize=100`,
          { token: f.dev },
        ),
      ),
    });
    const edited = (at: Date) =>
      t.db.withTenant(f.tenant.id, (tx) =>
        issuesRepo.updateMirror(tx, issue.id, { externalUpdatedAt: at }),
      );
    // Editada antes da spec: nada a avisar.
    await edited(new Date(Date.now() - 24 * 60 * 60 * 1000));
    let seen = await read();
    expect(seen.detail.externallyUpdatedSinceSpec).toBe(false);
    expect(seen.status.notices).not.toContain(notice);
    // Editada depois.
    await edited(new Date(Date.now() + 60_000));
    seen = await read();
    expect(seen.detail.externallyUpdatedSinceSpec).toBe(true);
    expect(seen.list.data.find((item) => item.key === key)!.externallyUpdatedSinceSpec).toBe(true);
    expect(seen.status.notices).toContain(notice);
    // Sem spec, a edição não gera aviso.
    const bare = await seedIssue(t.db, f.tenant, "Pagamentos", "ready", {
      externalUpdatedAt: new Date(),
    });
    const bareStatus = issueStatusSchema.parse(
      await ok(call(t.baseUrl, "GET", `/issues/${bare.externalKey}/status`, { token: f.dev })),
    );
    expect(bareStatus.notices.join(" ")).not.toContain("alterada no Jira");
  });
});
