// Feature 009: POST /webhooks/jira (URL única do app, ADR-0012). A API verifica o JWT, acha o tenant pelo
// site (`context.cloudId`) e pelo webhook que casou (`matchedWebhookIds`), grava a entrega (idempotência) e
// enfileira os eventos normalizados; quem decide o que fazer é o worker.
import { createHmac, randomUUID } from "node:crypto";
import { integrationsRepo, webhookDeliveriesRepo } from "@issue-pilot/db";
import { FAKE_JIRA_CLIENT_ID, FAKE_WEBHOOK_SECRETS } from "@issue-pilot/integrations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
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

interface Setup {
  tenant: SeededTenant;
  integrationId: string;
  cloudId: string;
  /** Ids do webhook registrado no Jira (fake) para a integração, como chegam em `matchedWebhookIds`. */
  webhookIds: number[];
}

async function setup(): Promise<Setup> {
  const tenant = await seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos"],
    users: { admin: { roles: [{ roleKey: "tenant_admin" }] } },
  });
  const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, "jira");
  const params = Object.fromEntries(started.url.searchParams);
  expect((await oauthCallback(t.baseUrl, "jira", params, started.cookie)).status).toBe(302);
  // Projeto com chave do Jira: é o que faz a API registrar o webhook da integração.
  const patched = await call(t.baseUrl, "PATCH", `/projects/${tenant.projects.Pagamentos}`, {
    token: tenant.users.admin!.token,
    body: { name: "Pagamentos", issueTrackerProjectKey: "PAG" },
  });
  expect(patched.status).toBe(200);
  const integration = await t.db.withTenant(
    tenant.id,
    async (tx) => (await integrationsRepo.findIntegrationByProvider(tx, "jira"))!,
  );
  expect(integration.webhookExternalIds).toHaveLength(1);
  return {
    tenant,
    integrationId: integration.id,
    cloudId: integration.externalAccountId,
    webhookIds: integration.webhookExternalIds.map(Number),
  };
}

const base64url = (value: string) => Buffer.from(value).toString("base64url");

function jwt(claims: Record<string, unknown>, secret: string = FAKE_WEBHOOK_SECRETS.jira): string {
  const now = Math.floor(Date.now() / 1000);
  const head = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify({ iat: now, exp: now + 900, ...claims }));
  const signature = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${signature}`;
}

function statusChange(externalId: string, key: string, statusId = "10003") {
  return {
    webhookEvent: "jira:issue_updated",
    timestamp: Date.now(),
    user: { accountId: "account-1" },
    issue: {
      id: externalId,
      key,
      fields: {
        summary: "Título secreto",
        status: { id: statusId, name: "Concluído" },
        labels: ["issue-pilot"],
      },
    },
    changelog: { items: [{ field: "status", from: "3", to: statusId }] },
  };
}

async function deliver(
  s: Setup,
  payload: unknown,
  options: {
    deliveryId?: string;
    token?: string;
    /** `matchedWebhookIds` da entrega; `null` manda o corpo sem o campo. */
    webhookIds?: number[] | null;
    cloudId?: string;
    rawBody?: string;
    path?: string;
  } = {},
) {
  const deliveryId = options.deliveryId ?? randomUUID();
  const token =
    options.token ??
    jwt({ iss: FAKE_JIRA_CLIENT_ID, context: { cloudId: options.cloudId ?? s.cloudId } });
  const matched = options.webhookIds === undefined ? s.webhookIds : options.webhookIds;
  const body =
    matched === null
      ? payload
      : { ...(payload as Record<string, unknown>), matchedWebhookIds: matched };
  const response = await fetch(`${t.baseUrl}${options.path ?? "/webhooks/jira"}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "x-atlassian-webhook-identifier": deliveryId,
    },
    body: options.rawBody ?? JSON.stringify(body),
  });
  return { status: response.status, deliveryId };
}

const delivery = (s: Setup, deliveryId: string) =>
  t.db.withTenant(s.tenant.id, (tx) => webhookDeliveriesRepo.findDelivery(tx, "jira", deliveryId));

const jobsFor = (s: Setup) => t.workflowQueue.webhookJobs.filter((j) => j.tenantId === s.tenant.id);

describe("POST /webhooks/jira", () => {
  it("mudança de status → 202: entrega received e job com o evento normalizado, sem o conteúdo", async () => {
    const s = await setup();
    const issue = await seedIssue(t.db, s.tenant, "Pagamentos", "implementing");
    const res = await deliver(s, statusChange(issue.externalId, issue.externalKey));
    expect(res.status).toBe(202);
    const row = await delivery(s, res.deliveryId);
    expect(row).toMatchObject({ status: "received", eventType: "jira:issue_updated" });
    expect(jobsFor(s)).toEqual([
      {
        tenantId: s.tenant.id,
        deliveryRowId: row!.id,
        provider: "jira",
        events: [
          {
            type: "issue.status_changed",
            externalId: issue.externalId,
            data: {
              key: issue.externalKey,
              statusId: "10003",
              labels: ["issue-pilot"],
              changed: ["status"],
              occurredAt: expect.any(String),
            },
          },
        ],
      },
    ]);
    expect(JSON.stringify(jobsFor(s))).not.toContain("Título secreto");
    // Nada muda na API: quem decide é o worker.
    expect(await eventsOf(t.db, s.tenant.id, "issue.external_change_detected")).toEqual([]);
  });

  it("entrega repetida → 200, sem job novo", async () => {
    const s = await setup();
    const issue = await seedIssue(t.db, s.tenant, "Pagamentos", "implementing");
    const payload = statusChange(issue.externalId, issue.externalKey);
    const first = await deliver(s, payload);
    expect(first.status).toBe(202);
    const again = await deliver(s, payload, { deliveryId: first.deliveryId });
    expect(again.status).toBe(200);
    expect(jobsFor(s)).toHaveLength(1);
  });

  it.each([
    [
      "assinatura de outro segredo",
      () => jwt({ iss: FAKE_JIRA_CLIENT_ID, context: { cloudId: "x" } }, "outro"),
    ],
    ["sem iss do app", () => jwt({ iss: "outro-app", context: { cloudId: "x" } })],
    ["sem context.cloudId", () => jwt({ iss: FAKE_JIRA_CLIENT_ID })],
    ["vencido", () => jwt({ iss: FAKE_JIRA_CLIENT_ID, context: { cloudId: "x" }, exp: 1 })],
    ["token malformado", () => "abc"],
  ])("%s → 401 e nada é gravado", async (_name, token) => {
    const s = await setup();
    const res = await deliver(s, statusChange("1", "PAG-1"), { token: token() });
    expect(res.status).toBe(401);
    expect(await delivery(s, res.deliveryId)).toBeNull();
    expect(jobsFor(s)).toEqual([]);
  });

  it("cloudId de outro site (webhook órfão) → 200 sem gravar nada", async () => {
    const s = await setup();
    const issue = await seedIssue(t.db, s.tenant, "Pagamentos", "implementing");
    const res = await deliver(s, statusChange(issue.externalId, issue.externalKey), {
      cloudId: "site-anterior",
    });
    expect(res.status).toBe(200);
    expect(await delivery(s, res.deliveryId)).toBeNull();
    expect(jobsFor(s)).toEqual([]);
  });

  it("dois tenants no mesmo site: a entrega vai para o tenant do webhook que casou", async () => {
    const [a, b] = [await setup(), await setup()];
    // O site fake é o mesmo para todos: só o id do webhook separa os tenants.
    expect(a.cloudId).toBe(b.cloudId);
    const issueA = await seedIssue(t.db, a.tenant, "Pagamentos", "implementing");
    const onlyA = await deliver(a, statusChange(issueA.externalId, issueA.externalKey));
    expect(onlyA.status).toBe(202);
    expect(await delivery(a, onlyA.deliveryId)).toMatchObject({ status: "received" });
    expect(await delivery(b, onlyA.deliveryId)).toBeNull();
    expect(jobsFor(b)).toEqual([]);

    // A mesma entrega casou com o webhook dos dois: gravada e enfileirada em cada um.
    const both = await deliver(a, statusChange(issueA.externalId, issueA.externalKey), {
      webhookIds: [...a.webhookIds, ...b.webhookIds],
    });
    expect(both.status).toBe(202);
    expect(await delivery(a, both.deliveryId)).toMatchObject({ status: "received" });
    expect(await delivery(b, both.deliveryId)).toMatchObject({ status: "received" });
    expect(jobsFor(a)).toHaveLength(2);
    expect(jobsFor(b)).toHaveLength(1);
  });

  it("a rota antiga, com o id da integração, não existe mais", async () => {
    const s = await setup();
    const res = await deliver(s, statusChange("1", "PAG-1"), {
      path: `/webhooks/jira/${s.integrationId}`,
    });
    expect(res.status).toBe(404);
    expect(await delivery(s, res.deliveryId)).toBeNull();
  });

  it("webhook de outro registro, sem matchedWebhookIds ou integração desconectada → 200 sem gravar nada", async () => {
    const s = await setup();
    const payload = statusChange("1", "PAG-1");
    for (const webhookIds of [[1], [], null]) {
      const res = await deliver(s, payload, { webhookIds });
      expect(res.status, JSON.stringify(webhookIds)).toBe(200);
      expect(await delivery(s, res.deliveryId)).toBeNull();
    }
    // Campo fora do formato não derruba a rota.
    const odd = await deliver(s, { ...payload, matchedWebhookIds: "x" }, { webhookIds: null });
    expect(odd.status).toBe(200);
    await t.db.withTenant(s.tenant.id, (tx) =>
      integrationsRepo.updateIntegration(tx, s.integrationId, { status: "disconnected" }),
    );
    const res = await deliver(s, payload);
    expect(res.status).toBe(200);
    expect(await delivery(s, res.deliveryId)).toBeNull();
    expect(jobsFor(s)).toEqual([]);
  });

  it("tarefa criada ou editada (feature 010) → 202, com o evento da entrada na fila, sem o conteúdo", async () => {
    const s = await setup();
    const created = await deliver(s, {
      ...statusChange("1", "PAG-1"),
      webhookEvent: "jira:issue_created",
    });
    expect(created.status).toBe(202);
    expect(await delivery(s, created.deliveryId)).toMatchObject({
      status: "received",
      eventType: "jira:issue_created",
    });
    const summary = statusChange("1", "PAG-1");
    // `toString` aqui é o campo do changelog do Jira, não o método.
    summary.changelog.items = [
      { field: "summary", fromString: "Segredo", toString: "Outro segredo" },
    ] as never;
    const edited = await deliver(s, summary);
    expect(edited.status).toBe(202);
    const jobs = jobsFor(s);
    expect(jobs.map((job) => job.events)).toMatchObject([
      [{ type: "issue.created", externalId: "1", data: { key: "PAG-1" } }],
      [{ type: "issue.updated", externalId: "1", data: { key: "PAG-1", changed: ["summary"] } }],
    ]);
    expect(JSON.stringify(jobs)).not.toContain("egredo");
  });

  it("evento que a pipeline não trata (outro campo, tarefa apagada) → 200, gravado como ignored", async () => {
    const s = await setup();
    const rank = statusChange("1", "PAG-1");
    rank.changelog.items = [{ field: "Rank", from: "a", to: "b" }];
    const edited = await deliver(s, rank);
    expect(edited.status).toBe(200);
    expect(await delivery(s, edited.deliveryId)).toMatchObject({ status: "ignored" });
    const deleted = await deliver(s, {
      ...statusChange("1", "PAG-1"),
      webhookEvent: "jira:issue_deleted",
    });
    expect(deleted.status).toBe(200);
    expect(await delivery(s, deleted.deliveryId)).toMatchObject({
      status: "ignored",
      eventType: "jira:issue_deleted",
    });
    // JSON malformado é recusado pelo parser da API (400) antes da rota: nada é gravado.
    const broken = await deliver(s, null, { rawBody: "{não é json" });
    expect(broken.status).toBe(400);
    expect(await delivery(s, broken.deliveryId)).toBeNull();
    expect(jobsFor(s)).toEqual([]);
  });

  it("fila fora do ar → 503 e entrega failed; a reentrega do Jira é processada", async () => {
    const s = await setup();
    const issue = await seedIssue(t.db, s.tenant, "Pagamentos", "implementing");
    const payload = statusChange(issue.externalId, issue.externalKey);
    t.workflowQueue.failWebhooks = true;
    let first: Awaited<ReturnType<typeof deliver>>;
    try {
      first = await deliver(s, payload);
      expect(first.status).toBe(503);
    } finally {
      t.workflowQueue.failWebhooks = false;
    }
    expect(await delivery(s, first.deliveryId)).toMatchObject({ status: "failed", error: "queue" });
    const again = await deliver(s, payload, { deliveryId: first.deliveryId });
    expect(again.status).toBe(202);
    expect(await delivery(s, first.deliveryId)).toMatchObject({ status: "received", error: null });
    expect(jobsFor(s)).toHaveLength(1);
  });
});
