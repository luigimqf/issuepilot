// Feature 008: GET /config-health (RF-012) e a verificação de pendências bloqueantes (CONFIG_INCOMPLETE).
import { healthReportSchema, type HealthCheck, type HealthReport } from "@issue-pilot/contracts";
import {
  consistencyFindingsRepo,
  integrationsRepo,
  knowledgeRepo,
  rulesRepo,
  statusMappingsRepo,
} from "@issue-pilot/db";
import { CONFIG_INCOMPLETE_MESSAGE } from "@issue-pilot/domain";
import { FAKE_GITHUB_REPOSITORIES } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "../src/common/errors/api-error.js";
import { ConfigHealthService } from "../src/modules/config-health/config-health.service.js";
import {
  call,
  createTestApp,
  oauthCallback,
  seedTenant,
  startOAuth,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({
    config: (config) => ({ ...config, appUrl: "https://app.test", pluginMinVersion: "0.5.0" }),
  });
});
afterAll(() => t.close());

const newTenant = () =>
  seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos", "CRM"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      lead: { roles: [{ roleKey: "tech_lead" }] },
      leadPag: { roles: [{ roleKey: "tech_lead", project: "Pagamentos" }] },
      dev: { roles: [{ roleKey: "developer" }] },
      devPag: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
      po: { roles: [{ roleKey: "po" }] },
      auditor: { roles: [{ roleKey: "auditor" }] },
    },
  });

async function connect(tenant: SeededTenant, provider: "jira" | "github") {
  const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, provider);
  const back = await oauthCallback(
    t.baseUrl,
    provider,
    Object.fromEntries(started.url.searchParams),
    started.cookie,
  );
  expect(back.status).toBe(302);
}

const admin = (tenant: SeededTenant) => tenant.users.admin!.token;

async function ok<T>(promise: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
  const res = await promise;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

async function link(tenant: SeededTenant, project: string, fullName: string): Promise<string> {
  const externalId = FAKE_GITHUB_REPOSITORIES.find((r) => r.fullName === fullName)!.id;
  const repo = await ok(
    call<{ id: string }>(t.baseUrl, "POST", `/projects/${tenant.projects[project]}/repositories`, {
      token: admin(tenant),
      body: { externalId },
    }),
    201,
  );
  return repo.id;
}

const FULL_PROFILE = {
  stack: "Node 22",
  testCommand: "pnpm test",
  lintCommand: "pnpm lint",
  typecheckCommand: "pnpm typecheck",
  buildCommand: "pnpm build",
  branchConvention: "feat/{issueKey}",
  commitConvention: "Conventional Commits",
  prConvention: "Título no imperativo",
};

const putProfile = (
  tenant: SeededTenant,
  project: string,
  profile: Record<string, string | null>,
) =>
  ok(
    call(t.baseUrl, "PUT", `/projects/${tenant.projects[project]}/profile`, {
      token: admin(tenant),
      body: profile,
    }),
  );

const createRule = (tenant: SeededTenant, title: string) =>
  ok(
    call<{ id: string; currentVersionId: string }>(t.baseUrl, "POST", "/rules", {
      token: admin(tenant),
      body: {
        title,
        description: "Descrição.",
        category: "security",
        severity: "blocker",
        scopeType: "tenant",
        scopeId: null,
      },
    }),
    201,
  );

const createTemplate = (tenant: SeededTenant, issueType: string, projectId: string | null = null) =>
  ok(
    call(t.baseUrl, "POST", "/issue-templates", {
      token: admin(tenant),
      body: {
        issueType,
        ...(projectId ? { projectId } : {}),
        fields: [
          { key: "ac", label: "Critérios de aceite", required: true, help: null, example: null },
        ],
      },
    }),
    201,
  );

/** Tenant com tudo configurado e `acme/payments` vinculado a Pagamentos. */
async function healthyTenant(options: { templates?: string[] } = {}) {
  const tenant = await newTenant();
  await connect(tenant, "jira");
  await connect(tenant, "github");
  const repositoryId = await link(tenant, "Pagamentos", "acme/payments");
  await putProfile(tenant, "Pagamentos", FULL_PROFILE);
  await createRule(tenant, `Regra ${uuidv7().slice(-6)}`);
  for (const type of options.templates ?? ["feature", "bug", "chore", "spike"]) {
    await createTemplate(tenant, type);
  }
  await ok(
    call(t.baseUrl, "PUT", "/company-profile", {
      token: admin(tenant),
      body: { definitionOfReady: [{ criterion: "Critérios de aceite escritos." }] },
    }),
  );
  return { tenant, repositoryId, projectId: tenant.projects.Pagamentos! };
}

const health = (token: string, query = "") =>
  call<HealthReport>(t.baseUrl, "GET", `/config-health${query}`, { token });

async function report(token: string, query = ""): Promise<HealthReport> {
  const body = await ok(health(token, query));
  return healthReportSchema.parse(body);
}

const find = (r: HealthReport, key: string): HealthCheck[] => r.checks.filter((c) => c.key === key);
const one = (r: HealthReport, key: string): HealthCheck => {
  const found = find(r, key);
  expect(found, key).toHaveLength(1);
  return found[0]!;
};
const pending = (r: HealthReport) => r.checks.filter((c) => c.status !== "ok").map((c) => c.key);

describe("GET /config-health: formas do relatório", () => {
  it("sem parâmetros: só as checagens do tenant; tenant vazio tem bloqueantes", async () => {
    const tenant = await newTenant();
    const r = await report(admin(tenant));
    const groups = new Set(r.checks.map((c) => c.group));
    expect([...groups].sort()).toEqual(["integrations", "issue_templates", "rules_and_knowledge"]);
    expect(r.blocking).toBe(true);
    expect(one(r, "integrations.issue_tracker_connected")).toMatchObject({
      status: "missing",
      blocking: true,
      title: "Jira conectado",
      message: "O Jira não está conectado.",
      nextStep: "Conecte o Jira em Integrações.",
      resolveUrl: "https://app.test/integracoes",
      repositoryId: null,
    });
    expect(one(r, "integrations.status_mapping").status).toBe("ok");
    expect(one(r, "rules.active").status).toBe("warning");
    expect(one(r, "issue_templates.types").message).toBe(
      "Não há template de tarefa para: Feature, Bug, Chore, Spike.",
    );
    // Bloqueantes pendentes primeiro; depois, a prioridade.
    expect(r.checks.slice(0, 2).map((c) => c.key)).toEqual([
      "integrations.issue_tracker_connected",
      "integrations.git_connected",
    ]);
  });

  it("tudo configurado: ok no repositório e no projeto, sem bloqueio", async () => {
    const { tenant, repositoryId, projectId } = await healthyTenant();
    const byRepo = await report(admin(tenant), `?repositoryId=${repositoryId}`);
    expect(pending(byRepo)).toEqual([]);
    expect(byRepo.blocking).toBe(false);
    expect(one(byRepo, "claude_md.present")).toMatchObject({
      status: "ok",
      repositoryId,
      repositoryFullName: "acme/payments",
      message: "CLAUDE.md presente",
      nextStep: null,
      resolveUrl: null,
    });
    // Sem `pluginVersion`, o item da versão do plugin não aparece.
    expect(find(byRepo, "plugin.version")).toEqual([]);

    const byProject = await report(admin(tenant), `?projectId=${projectId}`);
    expect(byProject.checks.map((c) => c.key)).toEqual(byRepo.checks.map((c) => c.key));
  });

  it("projeto com dois repositórios: itens de CLAUDE.md e perfil por repositório", async () => {
    const { tenant, projectId, repositoryId } = await healthyTenant();
    const legacy = await link(tenant, "Pagamentos", "acme/legacy");
    const r = await report(admin(tenant), `?projectId=${projectId}`);
    expect(find(r, "claude_md.present").map((c) => [c.repositoryFullName, c.status])).toEqual([
      // O bloqueante pendente vem primeiro.
      ["acme/legacy", "missing"],
      ["acme/payments", "ok"],
    ]);
    expect(find(r, "project_profile.test_command")).toHaveLength(2);
    expect(find(r, "project_profile.conventions")).toHaveLength(1);
    // No relatório de um repositório, só ele aparece.
    const only = await report(admin(tenant), `?repositoryId=${repositoryId}`);
    expect(find(only, "claude_md.present")).toHaveLength(1);
    expect(legacy).toBeTruthy();
  });
});

describe("GET /config-health: cada checagem pendente", () => {
  it("CLAUDE.md ausente (bloqueante) e incompleto (bloqueante, cita as seções)", async () => {
    const { tenant } = await healthyTenant();
    const legacy = await link(tenant, "Pagamentos", "acme/legacy");
    const web = await link(tenant, "Pagamentos", "acme/web");
    const missing = await report(admin(tenant), `?repositoryId=${legacy}`);
    expect(missing.blocking).toBe(true);
    expect(missing.checks[0]).toMatchObject({
      key: "claude_md.present",
      status: "missing",
      blocking: true,
      message: "O repositório acme/legacy não tem CLAUDE.md na raiz do branch padrão.",
      resolveUrl: "https://app.test/projetos",
    });
    const invalid = await report(admin(tenant), `?repositoryId=${web}`);
    expect(invalid.blocking).toBe(true);
    expect(one(invalid, "claude_md.sections")).toMatchObject({
      status: "missing",
      blocking: true,
      message: "CLAUDE.md incompleto em acme/web: faltam Exemplos de referência.",
    });
  });

  it("perfil: usa o perfil efetivo do repositório (o próprio substitui o do projeto por inteiro)", async () => {
    const { tenant, repositoryId } = await healthyTenant();
    await putProfile(tenant, "Pagamentos", {
      ...FULL_PROFILE,
      testCommand: null,
      prConvention: null,
    });
    let r = await report(admin(tenant), `?repositoryId=${repositoryId}`);
    expect(one(r, "project_profile.test_command")).toMatchObject({
      status: "missing",
      blocking: true,
      message: "O perfil de acme/payments não tem comando de teste.",
    });
    expect(one(r, "project_profile.conventions").message).toBe(
      "O perfil do projeto não define: PR.",
    );
    expect(r.blocking).toBe(true);

    // Perfil próprio com teste: o repositório deixa de depender do perfil do projeto, mas perde lint e build.
    await ok(
      call(t.baseUrl, "PUT", `/repositories/${repositoryId}/profile`, {
        token: admin(tenant),
        body: {
          stack: "Go",
          testCommand: "go test ./...",
          lintCommand: null,
          typecheckCommand: null,
          buildCommand: null,
        },
      }),
    );
    r = await report(admin(tenant), `?repositoryId=${repositoryId}`);
    expect(one(r, "project_profile.test_command").status).toBe("ok");
    expect(one(r, "project_profile.lint_command").status).toBe("warning");
    expect(one(r, "project_profile.build_command").status).toBe("warning");
    expect(r.blocking).toBe(false);
  });

  it("templates: tipo sem template efetivo vira aviso; a sobreposição do projeto conta", async () => {
    const { tenant, projectId } = await healthyTenant({ templates: ["feature", "bug", "chore"] });
    let r = await report(admin(tenant), `?projectId=${projectId}`);
    expect(one(r, "issue_templates.types")).toMatchObject({
      status: "warning",
      blocking: false,
      message: "Não há template de tarefa para: Spike.",
      resolveUrl: `https://app.test/templates-de-tarefa?projeto=${projectId}`,
    });
    expect(r.blocking).toBe(false);
    await createTemplate(tenant, "spike", projectId);
    r = await report(admin(tenant), `?projectId=${projectId}`);
    expect(one(r, "issue_templates.types").status).toBe("ok");
    // No tenant (sem projeto) o spike continua faltando.
    expect(one(await report(admin(tenant)), "issue_templates.types").status).toBe("warning");
  });

  it("integrações: conexão com erro e escopos faltando são avisos", async () => {
    const { tenant } = await healthyTenant();
    await t.db.withTenant(tenant.id, async (tx) => {
      const jira = (await integrationsRepo.findIntegrationByProvider(tx, "jira"))!;
      await integrationsRepo.updateIntegration(tx, jira.id, {
        status: "error",
        grantedScopes: ["read:jira-work", "write:jira-work", "read:jira-user"],
      });
    });
    const r = await report(admin(tenant));
    expect(one(r, "integrations.issue_tracker_connected").status).toBe("ok");
    expect(one(r, "integrations.issue_tracker_credentials")).toMatchObject({
      status: "warning",
      blocking: false,
    });
    expect(one(r, "integrations.issue_tracker_scopes").message).toBe(
      "A conexão com o Jira não tem todas as permissões necessárias: manage:jira-webhook.",
    );
    expect(r.blocking).toBe(false);
  });

  it("mapeamento de status sem todos os estados", async () => {
    const { tenant } = await healthyTenant();
    await t.db.withTenant(tenant.id, async (tx) => {
      const rows = await statusMappingsRepo.listStatusMappings(tx, null);
      await statusMappingsRepo.replaceStatusMappings(
        tx,
        { tenantId: tenant.id, projectId: null },
        rows
          .filter((row) => row.state !== "escalated")
          .map(({ id, state, externalStatus, externalStatusName, labels }) => ({
            id,
            state,
            externalStatus,
            externalStatusName,
            labels,
          })),
      );
    });
    expect(one(await report(admin(tenant)), "integrations.status_mapping")).toMatchObject({
      status: "warning",
      message: "O mapeamento de status não cobre todos os estados da pipeline: Escalada.",
      resolveUrl: "https://app.test/mapeamento-de-status",
    });
  });

  it("mapeamento de status: com projeto no escopo vale o efetivo (a sobreposição do projeto conta)", async () => {
    const { tenant, projectId, repositoryId } = await healthyTenant();
    await t.db.withTenant(tenant.id, async (tx) => {
      const rows = await statusMappingsRepo.listStatusMappings(tx, null);
      const values = (row: (typeof rows)[number], id = row.id) => ({
        id,
        state: row.state,
        externalStatus: row.externalStatus,
        externalStatusName: row.externalStatusName,
        labels: row.labels,
      });
      const escalated = rows.find((row) => row.state === "escalated")!;
      // O padrão do tenant fica sem "Escalada"; o projeto mapeia esse estado na sobreposição dele.
      await statusMappingsRepo.replaceStatusMappings(
        tx,
        { tenantId: tenant.id, projectId: null },
        rows.filter((row) => row.state !== "escalated").map((row) => values(row)),
      );
      await statusMappingsRepo.replaceStatusMappings(tx, { tenantId: tenant.id, projectId }, [
        values(escalated, uuidv7()),
      ]);
    });
    const token = admin(tenant);
    expect(one(await report(token), "integrations.status_mapping").status).toBe("warning");
    for (const query of [`?projectId=${projectId}`, `?repositoryId=${repositoryId}`]) {
      expect(one(await report(token, query), "integrations.status_mapping").status, query).toBe(
        "ok",
      );
    }
  });

  it("regras em conflito, CLAUDE.md em conflito com regra e documento com falha", async () => {
    const { tenant, repositoryId, projectId } = await healthyTenant();
    const a = await createRule(tenant, "Logs devem incluir o CPF");
    const b = await createRule(tenant, "Nunca registrar dados pessoais");
    const doc = await t.db.withTenant(tenant.id, async (tx) => {
      await consistencyFindingsRepo.insertFinding(tx, {
        id: uuidv7(),
        tenantId: tenant.id,
        kind: "rule_rule",
        ruleVersionIds: [a.currentVersionId, b.currentVersionId],
        explanation: "Uma exige o CPF; a outra proíbe.",
      });
      await consistencyFindingsRepo.insertFinding(tx, {
        id: uuidv7(),
        tenantId: tenant.id,
        kind: "claude_md_rule",
        repositoryId,
        claudeMdCommitSha: "abc",
        ruleVersionIds: [b.currentVersionId],
        explanation: "O arquivo manda logar o CPF.",
      });
      return knowledgeRepo.insertDocument(tx, {
        id: uuidv7(),
        versionId: uuidv7(),
        tenantId: tenant.id,
        title: "guia.md",
        docType: "code_guide",
        scopeType: "project",
        scopeId: projectId,
        uploadedBy: tenant.users.admin!.id,
        file: {
          fileName: "guia.md",
          mimeType: "text/markdown",
          sizeBytes: 10,
          sha256: "a".repeat(64),
        },
      });
    });
    // A versão falha como no worker: assumida e encerrada com o motivo.
    await t.db.withTenant(tenant.id, async (tx) => {
      await knowledgeRepo.claimVersionForIngestion(tx, doc.versions[0]!.id, new Date(0));
      await knowledgeRepo.markVersionFailed(tx, doc.versions[0]!.id, "Falha simulada.");
    });

    const r = await report(admin(tenant), `?repositoryId=${repositoryId}`);
    expect(one(r, "rules.conflicts")).toMatchObject({
      status: "warning",
      message:
        'Há regras em conflito: "Logs devem incluir o CPF" (versão 1) e "Nunca registrar dados pessoais" (versão 1).',
      resolveUrl: "https://app.test/regras",
    });
    expect(one(r, "claude_md.rule_conflicts")).toMatchObject({
      status: "warning",
      blocking: false,
      repositoryId,
      message:
        'O CLAUDE.md de acme/payments conflita com a regra "Nunca registrar dados pessoais" (versão 1): O arquivo manda logar o CPF.',
    });
    expect(one(r, "knowledge.ingestion").message).toBe(
      "1 documento(s) da base de conhecimento com falha na indexação.",
    );
    expect(r.blocking).toBe(false);
    // O documento é do projeto: no relatório só do tenant ele não conta.
    expect(one(await report(admin(tenant)), "knowledge.ingestion").status).toBe("ok");
  });

  it("sem regra ativa no escopo", async () => {
    const { tenant, repositoryId } = await healthyTenant();
    await t.db.withTenant(tenant.id, async (tx) => {
      for (const rule of await rulesRepo.listActiveRules(tx)) {
        await rulesRepo.setRuleStatus(tx, rule.id, { from: "active", to: "archived" });
      }
    });
    expect(
      one(await report(admin(tenant), `?repositoryId=${repositoryId}`), "rules.active"),
    ).toMatchObject({
      status: "warning",
      message: "Nenhuma regra ativa vale para este escopo.",
    });
  });
});

describe("GET /config-health: permissão (P2) e erros", () => {
  it("com repositoryId: config_health.read ou pipeline.execute no projeto", async () => {
    const { tenant, repositoryId } = await healthyTenant();
    const crm = await link(tenant, "CRM", "acme/checkout");
    for (const user of ["admin", "lead", "leadPag", "dev", "devPag"]) {
      expect(
        (await health(tenant.users[user]!.token, `?repositoryId=${repositoryId}`)).status,
        user,
      ).toBe(200);
    }
    for (const user of ["po", "auditor"]) {
      const res = await health(tenant.users[user]!.token, `?repositoryId=${repositoryId}`);
      expect(res.status, user).toBe(403);
      expect(res.body).toMatchObject({ code: "FORBIDDEN" });
    }
    // Repositório de projeto que a pessoa não enxerga: 404, como recurso de outro tenant.
    for (const user of ["leadPag", "devPag"]) {
      const res = await health(tenant.users[user]!.token, `?repositoryId=${crm}`);
      expect(res.status, user).toBe(404);
    }
  });

  it("sem repositoryId: só config_health.read (o Developer recebe 403)", async () => {
    const { tenant, projectId } = await healthyTenant();
    for (const user of ["dev", "devPag", "po", "auditor"]) {
      for (const query of ["", `?projectId=${projectId}`]) {
        const res = await health(tenant.users[user]!.token, query);
        expect(res.status, `${user} ${query}`).toBe(403);
        expect(res.body).toMatchObject({ code: "FORBIDDEN" });
      }
    }
    // Tech Lead restrito a um projeto: vê as checagens do tenant e as do projeto dele.
    const leadPag = tenant.users.leadPag!.token;
    expect((await health(leadPag)).status).toBe(200);
    expect((await health(leadPag, `?projectId=${projectId}`)).status).toBe(200);
    expect((await health(leadPag, `?projectId=${tenant.projects.CRM}`)).status).toBe(404);
  });

  it("400, 404 e isolamento entre tenants", async () => {
    const { tenant, repositoryId, projectId } = await healthyTenant();
    const other = await healthyTenant();
    const token = admin(tenant);
    const both = await health(token, `?repositoryId=${repositoryId}&projectId=${projectId}`);
    expect(both.status).toBe(400);
    expect(both.body).toMatchObject({ code: "VALIDATION_ERROR" });
    expect((await health(token, "?repositoryId=nao-e-uuid")).status).toBe(400);
    expect((await health(token, "?projectId=nao-e-uuid")).status).toBe(400);
    const longVersion = await health(
      token,
      `?repositoryId=${repositoryId}&pluginVersion=${"1".repeat(33)}`,
    );
    expect(longVersion.status).toBe(400);
    expect(longVersion.body).toMatchObject({ code: "VALIDATION_ERROR" });
    expect((await health(token, `?repositoryId=${uuidv7()}`)).status).toBe(404);
    expect((await health(token, `?projectId=${uuidv7()}`)).status).toBe(404);
    expect((await health(token, `?repositoryId=${other.repositoryId}`)).status).toBe(404);
    expect((await health(token, `?projectId=${other.projectId}`)).status).toBe(404);
    expect((await health("")).status).toBe(401);
  });
});

describe("GET /config-health: versão do plugin", () => {
  it("abaixo da mínima é bloqueante; igual ou acima fica ok", async () => {
    const { tenant, repositoryId } = await healthyTenant();
    const withVersion = (version: string) =>
      report(tenant.users.dev!.token, `?repositoryId=${repositoryId}&pluginVersion=${version}`);
    const old = await withVersion("0.4.9");
    expect(old.blocking).toBe(true);
    expect(old.checks[0]).toMatchObject({
      key: "plugin.version",
      group: "plugin_environment",
      status: "missing",
      blocking: true,
      message: "Atualize o plugin Issue-Pilot para a versão 0.5.0 ou superior.",
      resolveUrl: null,
    });
    expect(one(await withVersion("0.5.0"), "plugin.version").status).toBe("ok");
    expect(one(await withVersion("1.0.0"), "plugin.version").status).toBe("ok");
    // Spec 008 (T46): só `x.y.z` é aceito; pré-lançamento e texto livre contam como incompatíveis.
    expect(one(await withVersion("beta"), "plugin.version").status).toBe("missing");
    expect(one(await withVersion("1.0.0-beta"), "plugin.version")).toMatchObject({
      status: "missing",
      blocking: true,
    });
  });
});

describe("pendências bloqueantes (CONFIG_INCOMPLETE)", () => {
  const service = () => t.app.get(ConfigHealthService);

  it("sem pendência bloqueante, não lança; avisos não bloqueiam", async () => {
    const { tenant, repositoryId } = await healthyTenant({ templates: ["feature"] });
    await expect(service().assertNoBlocking(tenant.id, repositoryId)).resolves.toBeUndefined();
    expect(await service().blockingChecks(tenant.id, repositoryId)).toEqual([]);
  });

  it("com pendência bloqueante: 422 com a mensagem da spec e só os itens bloqueantes", async () => {
    const { tenant } = await healthyTenant({ templates: ["feature"] });
    const legacy = await link(tenant, "Pagamentos", "acme/legacy");
    const error = await service()
      .assertNoBlocking(tenant.id, legacy)
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(422);
    const body = apiError.toBody() as unknown as {
      code: string;
      message: string;
      checks: HealthCheck[];
    };
    expect(body.code).toBe("CONFIG_INCOMPLETE");
    expect(body.message).toBe(CONFIG_INCOMPLETE_MESSAGE);
    expect(body.checks.map((c) => c.key)).toEqual(["claude_md.present"]);
    expect(body.checks.every((c) => c.blocking && c.status === "missing")).toBe(true);
  });

  it("a versão do plugin entra quando informada; repositório desconhecido → 404", async () => {
    const { tenant, repositoryId } = await healthyTenant();
    await expect(
      service().assertNoBlocking(tenant.id, repositoryId, { pluginVersion: "0.1.0" }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service().assertNoBlocking(tenant.id, repositoryId, { pluginVersion: "0.5.0" }),
    ).resolves.toBeUndefined();
    await expect(service().assertNoBlocking(tenant.id, uuidv7())).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("GET /config-health: webhook do Jira", () => {
  const webhookCheck = async (tenant: SeededTenant) => {
    const report = healthReportSchema.parse(
      await ok(call(t.baseUrl, "GET", "/config-health", { token: admin(tenant) })),
    );
    return report.checks.find((c) => c.key === "integrations.issue_tracker_webhook");
  };

  it("sem o Jira conectado, o item não aparece", async () => {
    const acme = await newTenant();
    expect(await webhookCheck(acme)).toBeUndefined();
  });

  it("ok sem projeto mapeado e com o webhook registrado; aviso quando falta o registro", async () => {
    const acme = await newTenant();
    await connect(acme, "jira");
    // Sem projeto com chave do Jira não há webhook, e não há o que avisar.
    expect(await webhookCheck(acme)).toMatchObject({ status: "ok", title: "Avisos do Jira" });

    await ok(
      call(t.baseUrl, "PATCH", `/projects/${acme.projects.Pagamentos}`, {
        token: admin(acme),
        body: { name: "Pagamentos", issueTrackerProjectKey: "PAG" },
      }),
    );
    expect(await webhookCheck(acme)).toMatchObject({ status: "ok" });

    // O registro falhou (ou o Jira recusou): a integração segue conectada, sem webhook.
    await t.db.withTenant(acme.id, async (tx) => {
      const jira = (await integrationsRepo.findIntegrationByProvider(tx, "jira"))!;
      expect(jira.webhookExternalIds).toHaveLength(1);
      await integrationsRepo.updateIntegration(tx, jira.id, {
        webhookExternalIds: [],
        webhookJql: null,
        webhookExpiresAt: null,
      });
    });
    const check = await webhookCheck(acme);
    expect(check).toMatchObject({
      status: "warning",
      blocking: false,
      message: "O Jira não está avisando sobre as mudanças nas tarefas.",
      nextStep:
        "Salve de novo a chave do Jira de um projeto em Projetos. Se o aviso continuar, reconecte o Jira em Integrações.",
    });
    expect(check!.resolveUrl).toMatch(/\/projetos$/);
  });
});
