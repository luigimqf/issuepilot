// Steps de RF-014 (máquina de estados, sincronização com o Jira e webhooks), feature 009.
// As tarefas são gravadas direto no banco (a importação é da 010). O fake do Jira do worker é outro
// processo: o que foi aplicado é lido do evento `issue.external_synced`.
import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { FAKE_JIRA_STATUSES } from "@issue-pilot/integrations";
import type { IssueEventRow, TenantFixture } from "../../support/world.js";
import { loggedInToken, run } from "./cli.steps.js";
import { Given, Then, When, type Person, type World } from "./fixtures.js";

const ISSUE_KEY = "PAG-42";
const REPOSITORY = "acme/payments";
const SYNC_TIMEOUT = 20_000;
/** As 8 tentativas com a espera do e2e (200 ms de base) levam cerca de 25 s. */
const EXHAUSTED_TIMEOUT = 90_000;

interface Setup {
  tenant: TenantFixture;
  projectId: string;
  dev: Person;
}

/** Tenant Acme com Jira e GitHub conectados (fake), projeto "Pagamentos" (chave PAG) e Ana, Developer. */
async function setup(world: World): Promise<Setup> {
  const existing = world.data.workflow as Setup | undefined;
  if (existing) return existing;
  const tenant = world.meTenant ?? (await world.createTenant("Acme"));
  world.meTenant = tenant;
  const { projectId } = await world.configureProject(tenant, { repository: REPOSITORY });
  const patched = await world.call("PATCH", `/projects/${projectId}`, {
    token: tenant.people.admin!.token,
    body: { name: "Pagamentos", issueTrackerProjectKey: "PAG" },
  });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  const dev = await world.addPerson(tenant, "ana", "developer", undefined, "ana@acme.com");
  world.me = dev;
  const created: Setup = { tenant, projectId, dev };
  world.data.workflow = created;
  return created;
}

async function seed(
  world: World,
  state: string,
  options: Parameters<World["seedIssue"]>[4] = {},
  key = ISSUE_KEY,
): Promise<string> {
  const { tenant, projectId } = await setup(world);
  const id = await world.seedIssue(tenant, projectId, key, state, options);
  // Em `spec_review` a tarefa tem spec (feature 011): é ela que o `approve` aprova.
  if (state === "spec_review") await world.seedSpec(tenant, id);
  world.data.issueId = id;
  world.data.issueKey = key;
  world.data.initialState = state;
  return id;
}

const issueId = (world: World) => world.data.issueId as string;

/** Token de CLI de Ana (um por cenário): o header do agente só vale com token de CLI. */
async function cliToken(world: World): Promise<string> {
  const { dev } = await setup(world);
  world.data.agentToken ??= (await world.issueCliToken(dev)).token;
  return world.data.agentToken as string;
}

/** `spec.md` mínimo com as cinco seções obrigatórias (feature 011). */
const SPEC_MD = ["Contexto", "Regras aplicáveis", "Design técnico", "Plano", "Histórico"]
  .map((title) => `## ${title}\n\nTexto.`)
  .join("\n\n");

/**
 * Salvar a spec (`spec_generating → spec_review`) e aprovar o plano (`spec_review → spec_approved`) têm rota
 * própria desde a feature 011; as outras transições passam pela rota genérica.
 */
async function transition(world: World, to: string, agent?: string) {
  const { dev, tenant, projectId } = await setup(world);
  const key = world.data.issueKey as string;
  if (to === "spec_approved") {
    return world.call("POST", `/issues/${key}/approvals`, {
      token: dev.token,
      body: { checkpoint: "plan", specVersion: 1 },
    });
  }
  if (to === "spec_review" && agent === "spec-writer") {
    const repositories = await world.call<{ data: Array<{ id: string }> }>(
      "GET",
      `/projects/${projectId}/repositories`,
      { token: tenant.people.admin!.token },
    );
    const saved = await world.call("POST", `/issues/${key}/spec/versions`, {
      token: await cliToken(world),
      headers: { "x-issue-pilot-agent": agent },
      body: {
        repositoryId: repositories.body.data[0]!.id,
        baseVersion: 0,
        contentMd: SPEC_MD,
        planJson: {},
        acceptanceCriteria: [{ code: "AC-1", text: "Critério." }],
        sources: { ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "e2e" },
        planTasks: [
          {
            code: "T-1",
            action: "add",
            description: "Tarefa.",
            coversAcceptanceCriteria: ["AC-1"],
            expectedTests: "Teste de aceite do AC-1.",
          },
        ],
      },
    });
    // A rota de salvar responde 201 com a spec; para os steps, vale como a transição feita.
    return { ...saved, status: saved.status === 201 ? 200 : saved.status };
  }
  return world.call("POST", `/issues/${key}/transitions`, {
    token: agent ? await cliToken(world) : dev.token,
    // A ida a `implementing` leva o repositório e a branch (feature 013); o estado é conferido antes deles.
    body: {
      to,
      ...(to === "implementing"
        ? { repositoryId: randomUUID(), branchName: `feat/${key}-teste` }
        : {}),
    },
    headers: agent ? { "x-issue-pilot-agent": agent } : undefined,
  });
}

async function events(world: World, type: string): Promise<IssueEventRow[]> {
  const { tenant } = await setup(world);
  return world.issueEvents(tenant, issueId(world), type);
}

/** Espera o n-ésimo `issue.external_synced` da tarefa e devolve o payload (status e labels aplicados). */
async function waitSynced(
  world: World,
  count = 1,
): Promise<{ statusId: string | null; labels: string[] }> {
  await expect
    .poll(async () => (await events(world, "issue.external_synced")).length, {
      timeout: SYNC_TIMEOUT,
      message: "o worker não sincronizou a tarefa com o Jira",
    })
    .toBeGreaterThanOrEqual(count);
  const synced = await events(world, "issue.external_synced");
  return synced[count - 1]!.payload as { statusId: string | null; labels: string[] };
}

const statusIdOf = (name: string) => {
  const status = FAKE_JIRA_STATUSES.find((s) => s.name === name);
  expect(status, `o fake do Jira não tem o status "${name}"`).toBeDefined();
  return status!.id;
};

async function map(
  world: World,
  state: string,
  mapping: { status?: string; statusId?: string; labels: string[] },
) {
  const { tenant, projectId } = await setup(world);
  const statusId = mapping.statusId ?? (mapping.status ? statusIdOf(mapping.status) : null);
  await world.setProjectStatusMapping(tenant, projectId, state, {
    statusId,
    statusName: mapping.status ?? null,
    labels: mapping.labels,
  });
}

function jiraStatusChange(world: World, toStatusId: string, labels: string[] = []) {
  return {
    webhookEvent: "jira:issue_updated",
    timestamp: Date.now(),
    issue: {
      // `seedIssue` grava o id da tarefa também como id externo.
      id: world.data.issueId as string,
      key: world.data.issueKey as string,
      fields: { status: { id: toStatusId, name: "Concluído" }, labels },
    },
    changelog: { items: [{ field: "status", from: "3", to: toStatusId }] },
  };
}

// ── Transições ──

Given("a tarefa {string} em {string}", async ({ world }, key: string, state: string) => {
  await seed(world, state, {}, key);
});

Given("a tarefa em {string}", async ({ world }, state: string) => {
  await seed(world, state);
});

Given(
  "o mapeamento {string} → status {string} + label {string}",
  async ({ world }, state: string, status: string, label: string) => {
    await map(world, state, { status, labels: [label] });
  },
);

When("a tarefa transiciona para {string}", async ({ world }, to: string) => {
  const result = await transition(world, to);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  expect(result.body).toMatchObject({ state: to, externalSyncStatus: "pending" });
});

Then("{string} é {string}", async ({ world }, field: string, value: string) => {
  expect(field).toBe("issues.state");
  const { tenant } = await setup(world);
  expect((await world.issueRow(tenant, issueId(world))).state).toBe(value);
});

Then(
  "um evento {string} com from {string} e to {string} é gravado na mesma transação",
  async ({ world }, type: string, from: string, to: string) => {
    const [event] = await events(world, type);
    expect(event).toMatchObject({ from_state: from, to_state: to, actor_type: "user" });
  },
);

Then(
  "em seguida, o Jira mostra o status {string} com a label {string}",
  async ({ world }, status: string, label: string) => {
    const applied = await waitSynced(world);
    expect(applied.statusId).toBe(statusIdOf(status));
    expect(applied.labels).toContain(label);
    const { tenant } = await setup(world);
    expect((await world.issueRow(tenant, issueId(world))).external_sync_status).toBe("synced");
  },
);

When("alguém tenta levá-la para {string}", async ({ world }, to: string) => {
  await transition(world, to);
});

When("um Developer tenta levá-la para {string}", async ({ world }, to: string) => {
  await transition(world, to);
});

Then(
  "recebo {int} com code {string} e a mensagem {string}",
  async ({ world }, status: number, code: string, message: string) => {
    expect(world.last?.status).toBe(status);
    expect(world.last?.body).toMatchObject({ code, message });
    const { tenant } = await setup(world);
    expect((await world.issueRow(tenant, issueId(world))).state).toBe(world.data.initialState);
  },
);

Then(
  "recebo {int} com code {string} e o estado não muda",
  async ({ world }, status: number, code: string) => {
    expect(world.last?.status).toBe(status);
    expect(world.last?.body).toMatchObject({ code });
    const { tenant } = await setup(world);
    expect((await world.issueRow(tenant, issueId(world))).state).toBe(world.data.initialState);
    expect(await events(world, "issue.transitioned")).toHaveLength(0);
  },
);

// ── Sincronização ──

Given(
  "{string} mapeado só com a label {string}",
  async ({ world }, state: string, label: string) => {
    await seed(world, "implementing");
    await map(world, state, { labels: [label] });
    world.data.label = label;
  },
);

When("a tarefa entra em {string}", async ({ world }, to: string) => {
  // `implementing → quality_check` é do agente `implementer`.
  const result = await transition(world, to, "implementer");
  expect(result.status, JSON.stringify(result.body)).toBe(200);
});

Then("só a label é aplicada no Jira e o status não muda", async ({ world }) => {
  const applied = await waitSynced(world);
  expect(applied.statusId).toBeNull();
  expect(applied.labels).toContain(world.data.label as string);
});

Given("a tarefa com a label {string}", async ({ world }, label: string) => {
  // A label chega ao Jira pela própria pipeline: o `spec-writer` salva a spec (`spec_generating → spec_review`).
  await seed(world, "spec_generating", { previousState: "ready" });
  await map(world, "spec_review", { labels: [label] });
  await map(world, "spec_approved", { labels: ["ip:spec-approved"] });
  const result = await transition(world, "spec_review", "spec-writer");
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  expect((await waitSynced(world)).labels).toContain(label);
});

When("ela vai para {string}", async ({ world }, to: string) => {
  const result = await transition(world, to);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
});

Then(
  "a label {string} é removida e {string} é aplicada",
  async ({ world }, removed: string, applied: string) => {
    const { labels } = await waitSynced(world, 2);
    expect(labels).not.toContain(removed);
    expect(labels).toContain(applied);
  },
);

Given("que o Jira responde 503", async ({ world }) => {
  const { tenant } = await setup(world);
  await seed(world, "spec_review");
  // O token do cenário `unavailable` faz o fake do Jira responder "fora do ar" em toda chamada.
  const { resultado } = await world.connectIntegration(tenant, "jira", {
    code: "fake-unavailable",
  });
  expect(resultado).toBe("conectado");
});

When("a tarefa transiciona", async ({ world }) => {
  const result = await transition(world, "spec_approved");
  expect(result.status, JSON.stringify(result.body)).toBe(200);
});

Then(
  "o estado interno muda, {string} fica {string}",
  async ({ world }, field: string, value: string) => {
    expect(field).toBe("external_sync_status");
    const { tenant } = await setup(world);
    const row = await world.issueRow(tenant, issueId(world));
    expect(row.state).toBe("spec_approved");
    expect(row.external_sync_status).toBe(value);
  },
);

Then(
  "a sincronização é tentada de novo com espera crescente até ter sucesso",
  async ({ world }) => {
    const { tenant } = await setup(world);
    // O Jira volta: a próxima tentativa do mesmo job sincroniza.
    const { resultado } = await world.connectIntegration(tenant, "jira");
    expect(resultado).toBe("conectado");
    await waitSynced(world);
    expect((await world.issueRow(tenant, issueId(world))).external_sync_status).toBe("synced");
  },
);

Given("que o Jira recusa a transição porque o status não existe mais", async ({ world }) => {
  await seed(world, "spec_review");
  await map(world, "spec_approved", {
    statusId: "99999",
    status: "Aprovado antigo",
    labels: ["ip:spec-approved"],
  });
  const result = await transition(world, "spec_approved");
  expect(result.status, JSON.stringify(result.body)).toBe(200);
});

When("as tentativas se esgotam", async ({ world }) => {
  await expect
    .poll(async () => (await events(world, "issue.external_sync_failed")).length, {
      timeout: EXHAUSTED_TIMEOUT,
      message: "a sincronização não chegou a falhar de vez",
    })
    .toBe(1);
});

Then("{string} fica {string}", async ({ world }, field: string, value: string) => {
  expect(field).toBe("external_sync_status");
  const { tenant } = await setup(world);
  const row = await world.issueRow(tenant, issueId(world));
  expect(row.external_sync_status).toBe(value);
  expect(row.external_sync_error).toBe("status_not_found");
});

Then("a saúde da configuração mostra {string}", async ({ world }, text: string) => {
  const { tenant, projectId } = await setup(world);
  const report = await world.call<{
    checks: Array<{ key: string; status: string; blocking: boolean; message: string }>;
  }>("GET", `/config-health?projectId=${projectId}`, { token: tenant.people.admin!.token });
  expect(report.status, JSON.stringify(report.body)).toBe(200);
  const check = report.body.checks.find((c) => c.key === "integrations.status_sync");
  expect(check).toMatchObject({ status: "warning", blocking: false });
  expect(check!.message).toBe(`${text}: o status "Aprovado antigo" não existe mais no Jira.`);
});

// ── Webhooks ──

When("recebo um webhook com assinatura errada", async ({ world }) => {
  const { tenant } = await setup(world);
  await seed(world, "implementing");
  const jira = await world.jiraIntegration(tenant);
  const fromJira = await world.sendJiraWebhook(jira, jiraStatusChange(world, "10003"), {
    cloudId: jira.cloudId,
    secret: "segredo-errado",
  });
  const fromGithub = await world.sendGithubWebhook(
    "installation",
    { action: "deleted", installation: { id: Number(await world.githubInstallationId(tenant)) } },
    { secret: "segredo-errado" },
  );
  world.data.webhooks = [fromJira, fromGithub];
});

Then("respondo 401 e nada é processado", async ({ world }) => {
  const { tenant } = await setup(world);
  const sent = world.data.webhooks as Array<{ status: number; deliveryId: string }>;
  for (const delivery of sent) {
    expect(delivery.status).toBe(401);
    expect(await world.webhookDeliveries(tenant, delivery.deliveryId)).toEqual([]);
  }
  expect(await world.issueEvents(tenant, issueId(world))).toEqual([]);
  const integrations = await world.call<{ data: Array<{ provider: string; status: string }> }>(
    "GET",
    "/integrations",
    { token: tenant.people.admin!.token },
  );
  expect(integrations.body.data.find((i) => i.provider === "github")?.status).toBe("connected");
});

Given("um webhook já processado com o mesmo id de entrega", async ({ world }) => {
  const { tenant } = await setup(world);
  await seed(world, "implementing");
  await map(world, "implementing", { status: "Em andamento", labels: ["ip:implementing"] });
  const jira = await world.jiraIntegration(tenant);
  const first = await world.sendJiraWebhook(jira, jiraStatusChange(world, "10003"), {
    cloudId: jira.cloudId,
  });
  expect(first.status).toBe(202);
  await expect
    .poll(() => world.webhookDeliveries(tenant, first.deliveryId), { timeout: SYNC_TIMEOUT })
    .toEqual(["processed"]);
  world.data.deliveryId = first.deliveryId;
});

When("ele chega de novo", async ({ world }) => {
  const { tenant } = await setup(world);
  const jira = await world.jiraIntegration(tenant);
  world.data.webhooks = [
    await world.sendJiraWebhook(jira, jiraStatusChange(world, "10003"), {
      cloudId: jira.cloudId,
      deliveryId: world.data.deliveryId as string,
    }),
  ];
});

Then("respondo 200 e não gero eventos duplicados", async ({ world }) => {
  const { tenant } = await setup(world);
  const [again] = world.data.webhooks as Array<{ status: number; deliveryId: string }>;
  expect(again!.status).toBe(200);
  expect(await world.webhookDeliveries(tenant, again!.deliveryId)).toEqual(["processed"]);
  expect(await events(world, "issue.external_change_detected")).toHaveLength(1);
});

Given(
  "uma entrega do Jira com assinatura válida e {string} diferente do site da integração",
  async ({ world }, claim: string) => {
    expect(claim).toBe("cloudId");
    await seed(world, "implementing");
  },
);

When("ela chega", async ({ world }) => {
  const { tenant } = await setup(world);
  const jira = await world.jiraIntegration(tenant);
  world.data.webhooks = [
    await world.sendJiraWebhook(jira, jiraStatusChange(world, "10003"), {
      cloudId: "site-anterior-0000",
    }),
  ];
});

Then("respondo 200 e nada é gravado", async ({ world }) => {
  const { tenant } = await setup(world);
  const [delivery] = world.data.webhooks as Array<{ status: number; deliveryId: string }>;
  expect(delivery!.status).toBe(200);
  expect(await world.webhookDeliveries(tenant, delivery!.deliveryId)).toEqual([]);
  expect(await world.issueEvents(tenant, issueId(world))).toEqual([]);
});

Given("a integração do GitHub conectada", async ({ world }) => {
  await setup(world);
});

When(
  "chega o webhook {string} com a ação {string}",
  async ({ world }, event: string, action: string) => {
    const { tenant } = await setup(world);
    const installationId = Number(await world.githubInstallationId(tenant));
    const sent = await world.sendGithubWebhook(event, {
      action,
      installation: { id: installationId },
    });
    expect(sent.status).toBe(202);
  },
);

Then(
  "a integração fica desconectada e um evento {string} de ator {string} é gravado",
  async ({ world }, type: string, actor: string) => {
    const { tenant } = await setup(world);
    const integrations = await world.call<{ data: Array<{ provider: string; status: string }> }>(
      "GET",
      "/integrations",
      { token: tenant.people.admin!.token },
    );
    const github = integrations.body.data.find((i) => i.provider === "github");
    // A integração continua listada, agora desconectada.
    expect(github?.status).toBe("disconnected");
    const rows = await world.tenantEvents(tenant, type);
    expect(rows.at(-1)).toMatchObject({
      actor_type: actor,
      payload: { reason: "installation_deleted" },
    });
  },
);

// ── Timeout ──

Given(
  "{string} em {string} vindo de {string} há mais de 2 h sem spec salva",
  async ({ world }, key: string, state: string, previous: string) => {
    await seed(world, state, { previousState: previous, minutesInState: 121 }, key);
  },
);

When("o job de timeout roda", async ({ world }) => {
  const { tenant } = await setup(world);
  await world.enqueueSpecTimeout(tenant);
});

Then(
  "{string} volta a {string} com o evento {string} de ator {string} e motivo {string}",
  async ({ world }, _key: string, state: string, type: string, actor: string, reason: string) => {
    const { tenant } = await setup(world);
    await expect
      .poll(async () => (await world.issueRow(tenant, issueId(world))).state, {
        timeout: SYNC_TIMEOUT,
      })
      .toBe(state);
    const [event] = await events(world, type);
    expect(event).toMatchObject({
      actor_type: actor,
      from_state: "spec_generating",
      to_state: state,
      payload: { reason },
    });
  },
);

// ── Mudança manual no Jira ──

When("alguém muda o status direto no Jira", async ({ world }) => {
  const { tenant } = await setup(world);
  await map(world, "implementing", { status: "Em andamento", labels: ["ip:implementing"] });
  const jira = await world.jiraIntegration(tenant);
  const sent = await world.sendJiraWebhook(jira, jiraStatusChange(world, "10003"), {
    cloudId: jira.cloudId,
  });
  expect(sent.status).toBe(202);
});

Then("o estado interno não muda", async ({ world }) => {
  const { tenant } = await setup(world);
  await expect
    .poll(async () => (await events(world, "issue.external_change_detected")).length, {
      timeout: SYNC_TIMEOUT,
    })
    .toBe(1);
  expect((await world.issueRow(tenant, issueId(world))).state).toBe(world.data.initialState);
  expect(await events(world, "issue.transitioned")).toHaveLength(0);
});

Then("o worker reaplica o status mapeado de {string}", async ({ world }, state: string) => {
  expect(state).toBe(world.data.initialState);
  const applied = await waitSynced(world);
  expect(applied.statusId).toBe(statusIdOf("Em andamento"));
});

// ── CLI ──

When(
  "o dev usa a ferramenta {string} para levar {string} a {string}",
  async ({ world }, tool: string, key: string, to: string) => {
    await setup(world);
    world.data.remote = `https://github.com/${REPOSITORY}.git`;
    await loggedInToken(world);
    const output = await run(world, tool, { issueKey: key, to });
    expect(output).toContain(to);
  },
);
