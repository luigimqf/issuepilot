// Feature 009: timeout de 2 h de `spec_generating`, varredura das sincronizações pendentes e retenção das
// entregas de webhook.
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { createIntegrationProviders, type IntegrationProviders } from "@issue-pilot/integrations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { purgeWebhookDeliveries } from "../src/workflow/deliveries-purge.js";
import { timeOutSpecGenerating } from "../src/workflow/spec-timeout.js";
import { sweepPendingIssueSync } from "../src/workflow/sync-sweep.js";
import {
  eventsOf,
  findIssue,
  seedWorkflowIssue,
  seedWorkflowTenant,
  syncRecorder,
  testVault,
  type SeedContext,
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

const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms);

describe("issues.spec_generating.timeout", () => {
  it.each([
    ["ready", "ready"],
    ["spec_review", "spec_review"],
    ["escalated", "escalated"],
    [null, "ready"],
  ] as const)(
    "anterior %s: volta a %s, com evento de ator system e motivo timeout",
    async (previous, target) => {
      const t = await seedWorkflowTenant(ctx);
      const issue = await seedWorkflowIssue(ctx, t, "spec_generating", {
        issue: {
          previousState: previous,
          stateChangedAt: ago(2 * HOUR + 60_000),
          externalSyncStatus: "synced",
        },
      });
      const recorder = syncRecorder();
      const summary = await timeOutSpecGenerating(
        { db, enqueueIssueSync: recorder.enqueue },
        { tenantId: t.tenantId },
      );
      expect(summary).toEqual({ timedOut: 1, errors: 0 });
      expect(await findIssue(ctx, t, issue.id)).toMatchObject({
        state: target,
        previousState: null,
        externalSyncStatus: "pending",
      });
      const [event] = await eventsOf(ctx, t, "issue.transitioned", issue.id);
      expect(event).toMatchObject({
        actorType: "system",
        actorId: "worker:issues.spec_generating.timeout",
        fromState: "spec_generating",
        toState: target,
        payload: { trigger: "timeout", reason: "timeout" },
      });
      expect(recorder.jobs).toEqual([{ tenantId: t.tenantId, issueId: issue.id }]);
      // É uma transição: recomeça a sincronização que esperava nova tentativa.
      expect(recorder.restarted).toEqual([issue.id]);
    },
  );

  it("menos de 2 h, ou outro estado: nada muda", async () => {
    const t = await seedWorkflowTenant(ctx);
    const recent = await seedWorkflowIssue(ctx, t, "spec_generating", {
      issue: { previousState: "ready", stateChangedAt: ago(2 * HOUR - 60_000) },
    });
    const other = await seedWorkflowIssue(ctx, t, "spec_review", {
      issue: { stateChangedAt: ago(5 * HOUR) },
    });
    const recorder = syncRecorder();
    expect(
      await timeOutSpecGenerating(
        { db, enqueueIssueSync: recorder.enqueue },
        { tenantId: t.tenantId },
      ),
    ).toEqual({ timedOut: 0, errors: 0 });
    expect((await findIssue(ctx, t, recent.id)).state).toBe("spec_generating");
    expect((await findIssue(ctx, t, other.id)).state).toBe("spec_review");
    expect(recorder.jobs).toEqual([]);
  });

  it("com tenantId no job, as tarefas de outros tenants ficam de fora; sem ele, entram todas", async () => {
    const [a, b] = [await seedWorkflowTenant(ctx), await seedWorkflowTenant(ctx)];
    const stuck = { issue: { previousState: "ready" as const, stateChangedAt: ago(3 * HOUR) } };
    const issueA = await seedWorkflowIssue(ctx, a, "spec_generating", stuck);
    const issueB = await seedWorkflowIssue(ctx, b, "spec_generating", stuck);
    const recorder = syncRecorder();
    await timeOutSpecGenerating(
      { db, enqueueIssueSync: recorder.enqueue },
      { tenantId: a.tenantId },
    );
    expect((await findIssue(ctx, a, issueA.id)).state).toBe("ready");
    expect((await findIssue(ctx, b, issueB.id)).state).toBe("spec_generating");
    // Agendado (sem tenant): pega o que sobrou, de qualquer tenant.
    const summary = await timeOutSpecGenerating({ db, enqueueIssueSync: recorder.enqueue }, {});
    expect(summary.timedOut).toBeGreaterThanOrEqual(1);
    expect((await findIssue(ctx, b, issueB.id)).state).toBe("ready");
  });

  it("falha ao enfileirar a sincronização não desfaz o timeout", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_generating", {
      issue: { previousState: "ready", stateChangedAt: ago(3 * HOUR) },
    });
    const summary = await timeOutSpecGenerating(
      {
        db,
        enqueueIssueSync: async () => {
          throw new Error("redis fora");
        },
      },
      { tenantId: t.tenantId },
    );
    expect(summary).toEqual({ timedOut: 1, errors: 0 });
    expect((await findIssue(ctx, t, issue.id)).state).toBe("ready");
  });
});

describe("issues.sync.sweep", () => {
  it("reenfileira só as tarefas pending paradas há mais de 15 minutos", async () => {
    const t = await seedWorkflowTenant(ctx);
    const pending = await seedWorkflowIssue(ctx, t, "ready");
    const synced = await seedWorkflowIssue(ctx, t, "ready", {
      issue: { externalSyncStatus: "synced" },
    });
    // Recém-criada: ainda dentro do prazo.
    const now = syncRecorder();
    await sweepPendingIssueSync({ db, enqueueIssueSync: now.enqueue });
    expect(now.jobs.filter((job) => job.tenantId === t.tenantId)).toEqual([]);

    // Com o relógio 20 minutos à frente, a tarefa pending passou do prazo.
    const later = syncRecorder();
    const summary = await sweepPendingIssueSync({
      db,
      enqueueIssueSync: later.enqueue,
      now: () => new Date(Date.now() + 20 * 60_000),
    });
    const mine = later.jobs.filter((job) => job.tenantId === t.tenantId).map((job) => job.issueId);
    expect(mine).toEqual([pending.id]);
    expect(mine).not.toContain(synced.id);
    expect(summary.requeued).toBeGreaterThanOrEqual(1);
  });
});

describe("webhooks.deliveries.purge", () => {
  it("apaga as entregas com mais de 30 dias e devolve a contagem", async () => {
    const calls: Date[] = [];
    const fixed = new Date("2026-12-09T05:00:00.000Z");
    const summary = await purgeWebhookDeliveries({
      db: {
        purgeWebhookDeliveries: async (before: Date) => {
          calls.push(before);
          return 7;
        },
      },
      now: () => fixed,
    });
    expect(summary).toEqual({ deleted: 7 });
    expect(calls).toEqual([new Date("2026-11-09T05:00:00.000Z")]);
  });
});
