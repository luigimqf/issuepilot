// Feature 009: o job `webhook.process` decide o que fazer com uma entrega do Jira já normalizada.
import {
  createDbClient,
  issuesRepo,
  issueTemplatesRepo,
  webhookDeliveriesRepo,
  type DbClient,
} from "@issue-pilot/db";
import type { IssueIntakeJobData } from "@issue-pilot/domain";
import {
  createIntegrationProviders,
  type IntegrationProviders,
  type TrackerIssue,
} from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  intakeIssueByKey,
  type IntakeContext,
  type IssueIntakeDeps,
} from "../src/workflow/issue-intake.js";
import { processWebhookEvents } from "../src/workflow/webhook-events.js";
import {
  eventsOf,
  findIssue,
  mapProjectState,
  seedWorkflowIssue,
  seedWorkflowTenant,
  syncRecorder,
  testVault,
  type SeedContext,
  type WorkflowTenant,
} from "./workflow-helpers.js";

let db: DbClient;
let providers: IntegrationProviders;
let ctx: SeedContext;

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 3 });
  providers = createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" });
  ctx = { db, providers, vault: testVault() };
});

afterAll(() => db.close());

/** Entrega gravada pela API como `received`. */
async function received(t: WorkflowTenant): Promise<{ rowId: string; deliveryId: string }> {
  const deliveryId = uuidv7();
  const rowId = await db.withTenant(t.tenantId, (tx) =>
    webhookDeliveriesRepo.insertDelivery(tx, {
      id: uuidv7(),
      tenantId: t.tenantId,
      provider: "jira",
      deliveryId,
      eventType: "jira:issue_updated",
    }),
  );
  return { rowId: rowId!, deliveryId };
}

const deliveryStatus = async (t: WorkflowTenant, deliveryId: string) =>
  (
    await db.withTenant(t.tenantId, (tx) =>
      webhookDeliveriesRepo.findDelivery(tx, "jira", deliveryId),
    )
  )?.status;

const change = (externalId: string, key: string, statusId: string, labels: string[]) => ({
  type: "issue.status_changed",
  externalId,
  data: { key, statusId, labels, changed: ["status"] },
});

describe("webhook.process (Jira)", () => {
  it("status diferente do mapeado: evento, tarefa pending e job de sincronização; o estado interno não muda", async () => {
    const t = await seedWorkflowTenant(ctx);
    await mapProjectState(ctx, t, [
      { state: "implementing", statusId: "3", labels: ["ip:implementing"] },
    ]);
    const issue = await seedWorkflowIssue(ctx, t, "implementing", {
      issue: { externalSyncStatus: "synced" },
    });
    const recorder = syncRecorder();
    const delivery = await received(t);
    const outcome = await processWebhookEvents(
      { db, enqueueIssueSync: recorder.enqueue },
      {
        tenantId: t.tenantId,
        deliveryRowId: delivery.rowId,
        provider: "jira",
        events: [change(issue.externalId, issue.externalKey, "10003", ["ip:implementing"])],
      },
    );
    expect(outcome).toBe("processed");
    expect(await deliveryStatus(t, delivery.deliveryId)).toBe("processed");
    expect(await findIssue(ctx, t, issue.id)).toMatchObject({
      state: "implementing",
      externalSyncStatus: "pending",
    });
    expect(recorder.jobs).toEqual([{ tenantId: t.tenantId, issueId: issue.id }]);
    const [event] = await eventsOf(ctx, t, "issue.external_change_detected", issue.id);
    expect(event).toMatchObject({
      actorType: "webhook",
      actorId: "jira",
      projectId: t.projectId,
      payload: { state: "implementing", status: true, labels: false },
    });
    expect(await eventsOf(ctx, t, "issue.transitioned", issue.id)).toEqual([]);
  });

  it("label do estado removida à mão: também é reaplicada", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready", {
      issue: { externalSyncStatus: "synced" },
    });
    const recorder = syncRecorder();
    const delivery = await received(t);
    await processWebhookEvents(
      { db, enqueueIssueSync: recorder.enqueue },
      {
        tenantId: t.tenantId,
        deliveryRowId: delivery.rowId,
        provider: "jira",
        events: [
          {
            type: "issue.labels_changed",
            externalId: issue.externalId,
            data: {
              key: issue.externalKey,
              statusId: "10000",
              labels: ["issue-pilot"],
              changed: ["labels"],
            },
          },
        ],
      },
    );
    expect(recorder.jobs).toHaveLength(1);
    const [event] = await eventsOf(ctx, t, "issue.external_change_detected", issue.id);
    expect(event!.payload).toMatchObject({ status: false, labels: true });
  });

  it("Jira igual ao mapeado (a entrega da nossa própria sincronização): processed, sem evento nem job", async () => {
    const t = await seedWorkflowTenant(ctx);
    await mapProjectState(ctx, t, [
      { state: "implementing", statusId: "3", labels: ["ip:implementing"] },
    ]);
    const issue = await seedWorkflowIssue(ctx, t, "implementing", {
      issue: { externalSyncStatus: "synced" },
    });
    const recorder = syncRecorder();
    const delivery = await received(t);
    const outcome = await processWebhookEvents(
      { db, enqueueIssueSync: recorder.enqueue },
      {
        tenantId: t.tenantId,
        deliveryRowId: delivery.rowId,
        provider: "jira",
        events: [change(issue.externalId, issue.externalKey, "3", ["backend", "ip:implementing"])],
      },
    );
    expect(outcome).toBe("processed");
    expect(recorder.jobs).toEqual([]);
    expect((await findIssue(ctx, t, issue.id)).externalSyncStatus).toBe("synced");
    expect(await eventsOf(ctx, t, "issue.external_change_detected", issue.id)).toEqual([]);
  });

  it("entrega anterior à última sincronização (retrato velho da nossa própria mudança): sem evento nem job", async () => {
    const t = await seedWorkflowTenant(ctx);
    await mapProjectState(ctx, t, [
      { state: "implementing", statusId: "3", labels: ["ip:implementing"] },
    ]);
    const lastSyncedAt = new Date("2026-12-10T13:30:01.800Z");
    const issue = await seedWorkflowIssue(ctx, t, "implementing", {
      issue: { externalSyncStatus: "synced", lastSyncedAt },
    });
    // O Jira avisa da transição com as labels de antes: quando a entrega chega, a sincronização que a
    // causou já aplicou as labels e terminou.
    const stale = (occurredAt: string) => ({
      ...change(issue.externalId, issue.externalKey, "3", ["ip:spec_approved"]),
      data: {
        key: issue.externalKey,
        statusId: "3",
        labels: ["ip:spec_approved"],
        changed: ["status"],
        occurredAt,
      },
    });
    const recorder = syncRecorder();
    const before = await received(t);
    const outcome = await processWebhookEvents(
      { db, enqueueIssueSync: recorder.enqueue },
      {
        tenantId: t.tenantId,
        deliveryRowId: before.rowId,
        provider: "jira",
        events: [stale("2026-12-10T13:30:01.200Z")],
      },
    );
    expect(outcome).toBe("processed");
    expect(await deliveryStatus(t, before.deliveryId)).toBe("processed");
    expect(recorder.jobs).toEqual([]);
    expect((await findIssue(ctx, t, issue.id)).externalSyncStatus).toBe("synced");
    expect(await eventsOf(ctx, t, "issue.external_change_detected", issue.id)).toEqual([]);

    // A mesma divergência, mas de depois da sincronização (mudança manual): reaplica.
    const after = await received(t);
    await processWebhookEvents(
      { db, enqueueIssueSync: recorder.enqueue },
      {
        tenantId: t.tenantId,
        deliveryRowId: after.rowId,
        provider: "jira",
        events: [stale("2026-12-10T13:30:05.000Z")],
      },
    );
    expect(recorder.jobs).toEqual([{ tenantId: t.tenantId, issueId: issue.id }]);
    expect(await eventsOf(ctx, t, "issue.external_change_detected", issue.id)).toHaveLength(1);
  });

  it("sincronização já pendente: a entrega não gera evento nem outro job (o job pendente lê o Jira ao rodar)", async () => {
    const t = await seedWorkflowTenant(ctx);
    await mapProjectState(ctx, t, [
      { state: "implementing", statusId: "3", labels: ["ip:implementing"] },
    ]);
    const issue = await seedWorkflowIssue(ctx, t, "implementing", {
      issue: { externalSyncStatus: "pending" },
    });
    const recorder = syncRecorder();
    const delivery = await received(t);
    const outcome = await processWebhookEvents(
      { db, enqueueIssueSync: recorder.enqueue },
      {
        tenantId: t.tenantId,
        deliveryRowId: delivery.rowId,
        provider: "jira",
        events: [change(issue.externalId, issue.externalKey, "10003", [])],
      },
    );
    expect(outcome).toBe("processed");
    expect(recorder.jobs).toEqual([]);
    expect((await findIssue(ctx, t, issue.id)).externalSyncStatus).toBe("pending");
    expect(await eventsOf(ctx, t, "issue.external_change_detected", issue.id)).toEqual([]);
  });

  it("tarefa que não está na pipeline, evento de outro tipo ou dados fora do formato: ignored", async () => {
    const t = await seedWorkflowTenant(ctx);
    const recorder = syncRecorder();
    const delivery = await received(t);
    const outcome = await processWebhookEvents(
      { db, enqueueIssueSync: recorder.enqueue },
      {
        tenantId: t.tenantId,
        deliveryRowId: delivery.rowId,
        provider: "jira",
        events: [
          change("99999", "PAG-99999", "10003", []),
          { type: "issue.created", externalId: "1", data: {} },
          { type: "issue.status_changed", externalId: "2", data: { statusId: 3 } },
        ],
      },
    );
    expect(outcome).toBe("ignored");
    expect(await deliveryStatus(t, delivery.deliveryId)).toBe("ignored");
    expect(recorder.jobs).toEqual([]);
  });

  describe("falha ao processar a entrega (banco fora)", () => {
    /** O banco recusa a primeira transação (o processamento); as seguintes passam. */
    const failingOnce = (): DbClient => {
      let failed = false;
      return new Proxy(db, {
        get(target, property) {
          if (property !== "withTenant") return Reflect.get(target, property);
          return (...args: Parameters<DbClient["withTenant"]>) => {
            if (!failed) {
              failed = true;
              return Promise.reject(new Error("conexão perdida"));
            }
            return target.withTenant(...args);
          };
        },
      });
    };

    const job = (t: WorkflowTenant, rowId: string) => ({
      tenantId: t.tenantId,
      deliveryRowId: rowId,
      provider: "jira" as const,
      events: [change("1", "PAG-1", "10003", [])],
    });

    it("antes da última tentativa: relança e a entrega continua received", async () => {
      const t = await seedWorkflowTenant(ctx);
      const delivery = await received(t);
      await expect(
        processWebhookEvents(
          { db: failingOnce(), enqueueIssueSync: syncRecorder().enqueue },
          job(t, delivery.rowId),
          { lastAttempt: false },
        ),
      ).rejects.toThrow("conexão perdida");
      expect(await deliveryStatus(t, delivery.deliveryId)).toBe("received");
    });

    it("na última tentativa: a entrega fica failed com o código internal, em vez de presa em received", async () => {
      const t = await seedWorkflowTenant(ctx);
      const delivery = await received(t);
      const errors: unknown[] = [];
      const outcome = await processWebhookEvents(
        {
          db: failingOnce(),
          enqueueIssueSync: syncRecorder().enqueue,
          onProcessingError: (error) => errors.push(error),
        },
        job(t, delivery.rowId),
        { lastAttempt: true },
      );
      expect(outcome).toBe("failed");
      const row = await db.withTenant(t.tenantId, (tx) =>
        webhookDeliveriesRepo.findDelivery(tx, "jira", delivery.deliveryId),
      );
      expect(row).toMatchObject({ status: "failed", error: "internal" });
      expect(errors).toHaveLength(1);
    });
  });

  it("falha ao enfileirar a sincronização não desfaz a entrega (a varredura reenfileira a tarefa pending)", async () => {
    const t = await seedWorkflowTenant(ctx);
    await mapProjectState(ctx, t, [{ state: "implementing", statusId: "3", labels: [] }]);
    const issue = await seedWorkflowIssue(ctx, t, "implementing", {
      issue: { externalSyncStatus: "synced" },
    });
    const delivery = await received(t);
    const outcome = await processWebhookEvents(
      {
        db,
        enqueueIssueSync: async () => {
          throw new Error("redis fora");
        },
      },
      {
        tenantId: t.tenantId,
        deliveryRowId: delivery.rowId,
        provider: "jira",
        events: [change(issue.externalId, issue.externalKey, "10003", [])],
      },
    );
    expect(outcome).toBe("processed");
    expect((await findIssue(ctx, t, issue.id)).externalSyncStatus).toBe("pending");
  });
});

// ── Feature 010: tarefa criada ou editada dispara a entrada na pipeline ──

describe("webhook.process: tarefa criada e editada (feature 010)", () => {
  const SECTIONS = ["Contexto", "Critérios de aceite"];
  let n = 5000;

  async function setup() {
    const t = await seedWorkflowTenant(ctx);
    await db.withTenant(t.tenantId, (tx) =>
      issueTemplatesRepo.insertTemplate(tx, {
        id: uuidv7(),
        tenantId: t.tenantId,
        projectId: null,
        issueType: "feature",
        fields: SECTIONS.map((label, i) => ({
          key: `campo_${i}`,
          label,
          required: true,
          help: null,
          example: null,
        })),
        createdBy: t.userId,
      }),
    );
    return t;
  }

  function jira(t: WorkflowTenant, overrides: Partial<TrackerIssue> = {}): TrackerIssue {
    n += 1;
    const issue: TrackerIssue = {
      id: `ext-${uuidv7()}`,
      key: `PAG-${n}`,
      projectKey: "PAG",
      issueType: "Story",
      summary: `Tarefa ${n}`,
      description: SECTIONS.map((label) => `## ${label}\nTexto.`).join("\n\n"),
      status: { id: "10000", name: "A fazer" },
      labels: ["issue-pilot"],
      priority: null,
      url: `https://acme.atlassian.net/browse/PAG-${n}`,
      assignee: null,
      updatedAt: new Date(),
      ...overrides,
    };
    providers.fake!.state.seedIssue(t.siteId, issue);
    return issue;
  }

  function deps() {
    const recorder = syncRecorder();
    const intakeDeps: IssueIntakeDeps = {
      db,
      providers,
      vault: ctx.vault,
      enqueueIssueSync: recorder.enqueue,
      enqueueIssueComment: async () => undefined,
      cancelIssueComment: async () => undefined,
    };
    return {
      recorder,
      webhook: {
        db,
        enqueueIssueSync: recorder.enqueue,
        intakeIssue: (data: IssueIntakeJobData, context: IntakeContext) =>
          intakeIssueByKey(intakeDeps, data, context),
      },
    };
  }

  const run = async (
    t: WorkflowTenant,
    events: unknown[],
    options?: { lastAttempt: boolean },
    custom = deps(),
  ) => {
    const delivery = await received(t);
    const outcome = await processWebhookEvents(
      custom.webhook,
      {
        tenantId: t.tenantId,
        deliveryRowId: delivery.rowId,
        provider: "jira",
        events: events as never,
      },
      options,
    );
    return { outcome, status: await deliveryStatus(t, delivery.deliveryId), ...custom };
  };

  const byKey = (t: WorkflowTenant, key: string) =>
    db.withTenant(t.tenantId, (tx) => issuesRepo.findByKey(tx, key));

  it("criada com a label: a tarefa entra, a entrega fica processed e a sincronização é pedida", async () => {
    const t = await setup();
    const issue = jira(t);
    const { outcome, status, recorder } = await run(t, [
      { type: "issue.created", externalId: issue.id, data: { key: issue.key } },
    ]);
    expect(outcome).toBe("processed");
    expect(status).toBe("processed");
    const row = (await byKey(t, issue.key))!;
    expect(row.state).toBe("ready");
    expect(recorder.jobs).toEqual([{ tenantId: t.tenantId, issueId: row.id }]);
    const [imported] = await eventsOf(ctx, t, "issue.imported", row.id);
    expect(imported).toMatchObject({ actorType: "webhook", payload: { trigger: "webhook" } });
  });

  it("criada sem a label, de tipo fora da tabela ou que sumiu do Jira: ignored", async () => {
    const t = await setup();
    const noLabel = jira(t, { labels: [] });
    const epic = jira(t, { issueType: "Epic" });
    for (const [key, id] of [
      [noLabel.key, noLabel.id],
      [epic.key, epic.id],
      ["PAG-999998", "ext-nao-existe"],
    ]) {
      const { outcome, status } = await run(t, [
        { type: "issue.created", externalId: id, data: { key } },
      ]);
      expect(outcome, key).toBe("ignored");
      expect(status, key).toBe("ignored");
      expect(await byKey(t, key!)).toBeNull();
    }
  });

  it("label adicionada depois: o evento de labels da 009 e o da entrada na mesma entrega", async () => {
    const t = await setup();
    const issue = jira(t);
    const { outcome, recorder } = await run(t, [
      {
        type: "issue.labels_changed",
        externalId: issue.id,
        data: { key: issue.key, statusId: "10000", labels: ["issue-pilot"], changed: ["labels"] },
      },
      {
        type: "issue.updated",
        externalId: issue.id,
        data: { key: issue.key, changed: ["labels"], optInLabelAdded: true },
      },
    ]);
    expect(outcome).toBe("processed");
    const row = (await byKey(t, issue.key))!;
    expect(row.state).toBe("ready");
    // Uma sincronização só: a tarefa acabou de entrar com a sincronização pendente.
    expect(recorder.jobs).toEqual([{ tenantId: t.tenantId, issueId: row.id }]);
    expect(await eventsOf(ctx, t, "issue.external_change_detected", row.id)).toEqual([]);
  });

  it("editada na pipeline: revalida; label removida grava o evento", async () => {
    const t = await setup();
    const issue = jira(t, { description: "## Contexto\nSó isso." });
    await run(t, [{ type: "issue.created", externalId: issue.id, data: { key: issue.key } }]);
    expect((await byKey(t, issue.key))!.state).toBe("needs_info");
    providers.fake!.state.seedIssue(t.siteId, {
      ...issue,
      labels: [],
      description: SECTIONS.map((label) => `## ${label}\nTexto.`).join("\n\n"),
    });
    const { outcome } = await run(t, [
      {
        type: "issue.updated",
        externalId: issue.id,
        data: { key: issue.key, changed: ["description", "labels"], optInLabelRemoved: true },
      },
    ]);
    expect(outcome).toBe("processed");
    const row = (await byKey(t, issue.key))!;
    expect(row.state).toBe("ready");
    expect(await eventsOf(ctx, t, "issue.opt_in_label_removed", row.id)).toHaveLength(1);
  });

  it("entrega processada de novo depois de uma falha: o evento da label removida não se repete", async () => {
    const t = await setup();
    const issue = jira(t);
    await run(t, [{ type: "issue.created", externalId: issue.id, data: { key: issue.key } }]);
    providers.fake!.state.seedIssue(t.siteId, { ...issue, labels: [] });
    const custom = deps();
    // A segunda tarefa da entrega falha uma vez (Jira fora do ar): o job inteiro é refeito.
    let failures = 1;
    const webhook = {
      ...custom.webhook,
      intakeIssue: async (data: IssueIntakeJobData, context: IntakeContext) => {
        if (data.issueKey === "PAG-999997" && failures-- > 0) {
          return { status: "tracker_unavailable" as const };
        }
        return custom.webhook.intakeIssue(data, context);
      },
    };
    const delivery = await received(t);
    const job = {
      tenantId: t.tenantId,
      deliveryRowId: delivery.rowId,
      provider: "jira" as const,
      events: [
        {
          type: "issue.updated",
          externalId: issue.id,
          data: { key: issue.key, changed: ["labels"], optInLabelRemoved: true },
        },
        {
          type: "issue.updated",
          externalId: "ext-outra",
          data: { key: "PAG-999997", changed: ["summary"] },
        },
      ] as never,
    };
    await expect(processWebhookEvents(webhook, job)).rejects.toThrow();
    expect(await processWebhookEvents(webhook, job)).toBe("processed");
    const row = (await byKey(t, issue.key))!;
    const events = await eventsOf(ctx, t, "issue.opt_in_label_removed", row.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ payload: { deliveryId: delivery.rowId } });
  });

  it("status e descrição na mesma entrega: reaplica o mapeamento e atualiza o espelho", async () => {
    const t = await setup();
    await mapProjectState(ctx, t, [
      { state: "implementing", statusId: "3", labels: ["ip:implementing"] },
    ]);
    const seeded = await seedWorkflowIssue(ctx, t, "implementing", {
      issue: { externalSyncStatus: "synced" },
    });
    const tracked = providers.fake!.state.issues.get(`${t.siteId}/${seeded.externalKey}`)!;
    providers.fake!.state.seedIssue(t.siteId, { ...tracked, summary: "Título editado" });
    const { outcome, recorder } = await run(t, [
      change(seeded.externalId, seeded.externalKey, "10003", ["ip:implementing"]),
      {
        type: "issue.updated",
        externalId: seeded.externalId,
        data: { key: seeded.externalKey, changed: ["summary"] },
      },
    ]);
    expect(outcome).toBe("processed");
    expect(await findIssue(ctx, t, seeded.id)).toMatchObject({
      state: "implementing",
      title: "Título editado",
      externalSyncStatus: "pending",
    });
    expect(recorder.jobs).toEqual([{ tenantId: t.tenantId, issueId: seeded.id }]);
  });

  it("evento da entrada malformado é pulado; sem a entrada configurada, fica ignored", async () => {
    const t = await setup();
    const issue = jira(t);
    for (const event of [
      { type: "issue.created", externalId: issue.id, data: {} },
      { type: "issue.created", externalId: issue.id, data: { key: "pag 1" } },
      { type: "issue.updated", externalId: "", data: { key: issue.key } },
    ]) {
      expect((await run(t, [event])).outcome).toBe("ignored");
    }
    const recorder = syncRecorder();
    const without = await run(
      t,
      [{ type: "issue.created", externalId: issue.id, data: { key: issue.key } }],
      undefined,
      { recorder, webhook: { db, enqueueIssueSync: recorder.enqueue } as never },
    );
    expect(without.outcome).toBe("ignored");
    expect(await byKey(t, issue.key)).toBeNull();
  });

  it("Jira fora do ar: o job falha para tentar de novo; na última tentativa a entrega fica failed", async () => {
    const t = await seedWorkflowTenant(ctx, "unavailable");
    const event = { type: "issue.created", externalId: "ext-1", data: { key: "PAG-1" } };
    const custom = deps();
    const delivery = await received(t);
    const data = {
      tenantId: t.tenantId,
      deliveryRowId: delivery.rowId,
      provider: "jira" as const,
      events: [event] as never,
    };
    await expect(processWebhookEvents(custom.webhook, data)).rejects.toThrow();
    expect(await deliveryStatus(t, delivery.deliveryId)).toBe("received");
    expect(await processWebhookEvents(custom.webhook, data, { lastAttempt: true })).toBe("failed");
    expect(await deliveryStatus(t, delivery.deliveryId)).toBe("failed");
  });
});
