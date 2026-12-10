// Feature 009: o job `webhook.process` decide o que fazer com uma entrega do Jira já normalizada.
import { createDbClient, webhookDeliveriesRepo, type DbClient } from "@issue-pilot/db";
import { createIntegrationProviders, type IntegrationProviders } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
