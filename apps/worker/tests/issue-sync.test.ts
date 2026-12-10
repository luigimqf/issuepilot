// Feature 009 (RF-014): o job `issue.sync` deixa o Jira igual ao mapeamento efetivo do estado atual.
import { createDbClient, issuesRepo, type DbClient } from "@issue-pilot/db";
import { ISSUE_COMMENT_JOB, ISSUE_SYNC_JOB, WORKFLOW_QUEUE } from "@issue-pilot/domain";
import {
  createIntegrationProviders,
  IntegrationError,
  type IntegrationProviders,
  type IssueTrackerProvider,
} from "@issue-pilot/integrations";
import type { Job } from "bullmq";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createQueues, type WorkerDeps } from "../src/queues.js";
import { processIssueSync } from "../src/workflow/issue-sync.js";
import {
  eventsOf,
  findIssue,
  mapProjectState,
  seedWorkflowIssue,
  seedWorkflowTenant,
  testVault,
  trackerIssue,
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
afterEach(() => vi.restoreAllMocks());

const run = (data: { tenantId: string; issueId: string }, lastAttempt = false) =>
  processIssueSync({ ...ctx }, data, { lastAttempt });

type TrackerMethod = (...args: never[]) => unknown;

/** Envolve o tracker do fake: cada método pode ser trocado, e as chamadas ficam registradas. */
function spyTracker(overrides: Partial<Record<keyof IssueTrackerProvider, TrackerMethod>> = {}) {
  const calls: string[] = [];
  const create = providers.issueTracker.create.bind(providers.issueTracker);
  vi.spyOn(providers.issueTracker, "create").mockImplementation((connection) => {
    const real = create(connection);
    return new Proxy(real, {
      get(target, property: string) {
        const original =
          (overrides as Record<string, unknown>)[property] ?? Reflect.get(target, property);
        if (typeof original !== "function") return original;
        return (...args: unknown[]) => {
          calls.push(property);
          return (original as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  });
  return calls;
}

describe("issue.sync", () => {
  it("status e label do estado; a label do estado anterior sai; as outras ficam; o evento registra o aplicado", async () => {
    const t = await seedWorkflowTenant(ctx);
    await mapProjectState(ctx, t, [
      { state: "spec_review", labels: ["ip:spec-review"] },
      { state: "spec_approved", statusId: "10004", labels: ["ip:spec-approved"] },
    ]);
    const issue = await seedWorkflowIssue(ctx, t, "spec_approved", {
      tracker: { statusId: "10001", labels: ["issue-pilot", "ip:spec-review", "backend"] },
    });
    expect(await run({ tenantId: t.tenantId, issueId: issue.id })).toBe("synced");
    expect(trackerIssue(ctx, t, issue.externalKey)).toMatchObject({
      status: { id: "10004", name: "Aprovado" },
      labels: ["issue-pilot", "backend", "ip:spec-approved"],
    });
    const row = await findIssue(ctx, t, issue.id);
    expect(row).toMatchObject({ externalSyncStatus: "synced", externalSyncError: null });
    expect(row.lastSyncedAt).toBeInstanceOf(Date);
    const [event] = await eventsOf(ctx, t, "issue.external_synced", issue.id);
    expect(event).toMatchObject({
      actorType: "system",
      actorId: "worker:issue.sync",
      projectId: t.projectId,
      payload: {
        state: "spec_approved",
        statusId: "10004",
        labels: ["issue-pilot", "backend", "ip:spec-approved"],
      },
    });
  });

  it("estado mapeado só com label: o status do Jira não muda", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "quality_check", {
      tracker: { statusId: "3", labels: ["ip:implementing"] },
    });
    const calls = spyTracker();
    expect(await run({ tenantId: t.tenantId, issueId: issue.id })).toBe("synced");
    expect(calls).not.toContain("transition");
    expect(trackerIssue(ctx, t, issue.externalKey)).toMatchObject({
      status: { id: "3" },
      labels: ["ip:quality_check"],
    });
    const [event] = await eventsOf(ctx, t, "issue.external_synced", issue.id);
    expect(event!.payload).toMatchObject({ statusId: null, labels: ["ip:quality_check"] });
  });

  it("Jira já em dia: nenhuma escrita no Jira, e a tarefa fica synced", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready", { tracker: { labels: ["ip:ready"] } });
    const calls = spyTracker();
    expect(await run({ tenantId: t.tenantId, issueId: issue.id })).toBe("synced");
    expect(calls).toEqual(["getIssue"]);
    expect((await findIssue(ctx, t, issue.id)).externalSyncStatus).toBe("synced");
  });

  it("tarefa que não está pending (job repetido) ou que não existe: nada é feito", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready", {
      issue: { externalSyncStatus: "synced" },
    });
    const calls = spyTracker();
    expect(await run({ tenantId: t.tenantId, issueId: issue.id })).toBe("skipped");
    expect(await run({ tenantId: t.tenantId, issueId: t.projectId })).toBe("skipped");
    expect(calls).toEqual([]);
  });

  it("Jira fora do ar: relança para nova tentativa e a tarefa continua pending", async () => {
    const t = await seedWorkflowTenant(ctx, "unavailable");
    const issue = await seedWorkflowIssue(ctx, t, "spec_approved");
    await expect(run({ tenantId: t.tenantId, issueId: issue.id })).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(await findIssue(ctx, t, issue.id)).toMatchObject({
      externalSyncStatus: "pending",
      externalSyncError: null,
    });
    expect(await eventsOf(ctx, t, "issue.external_sync_failed", issue.id)).toEqual([]);
  });

  it("Jira fora do ar na última tentativa: failed com unavailable e evento", async () => {
    const t = await seedWorkflowTenant(ctx, "unavailable");
    const issue = await seedWorkflowIssue(ctx, t, "spec_approved");
    expect(await run({ tenantId: t.tenantId, issueId: issue.id }, true)).toBe("failed");
    expect(await findIssue(ctx, t, issue.id)).toMatchObject({
      externalSyncStatus: "failed",
      externalSyncError: "unavailable",
    });
    const [event] = await eventsOf(ctx, t, "issue.external_sync_failed", issue.id);
    expect(event).toMatchObject({
      actorType: "system",
      payload: { state: "spec_approved", error: "unavailable" },
    });
  });

  it("status mapeado que não existe mais: tenta de novo e, na última, failed com status_not_found", async () => {
    const t = await seedWorkflowTenant(ctx);
    await mapProjectState(ctx, t, [
      { state: "spec_approved", statusId: "99999", labels: ["ip:spec-approved"] },
    ]);
    const issue = await seedWorkflowIssue(ctx, t, "spec_approved");
    await expect(run({ tenantId: t.tenantId, issueId: issue.id })).rejects.toMatchObject({
      code: "transition_unavailable",
    });
    expect((await findIssue(ctx, t, issue.id)).externalSyncStatus).toBe("pending");
    expect(await run({ tenantId: t.tenantId, issueId: issue.id }, true)).toBe("failed");
    expect(await findIssue(ctx, t, issue.id)).toMatchObject({
      externalSyncStatus: "failed",
      externalSyncError: "status_not_found",
    });
  });

  it("o status existe mas o workflow do Jira não tem caminho: failed com transition_unavailable", async () => {
    const t = await seedWorkflowTenant(ctx);
    await mapProjectState(ctx, t, [{ state: "spec_approved", statusId: "10004", labels: [] }]);
    const issue = await seedWorkflowIssue(ctx, t, "spec_approved");
    spyTracker({
      transition: async () => {
        throw new IntegrationError("transition_unavailable", "sem caminho");
      },
    });
    expect(await run({ tenantId: t.tenantId, issueId: issue.id }, true)).toBe("failed");
    expect((await findIssue(ctx, t, issue.id)).externalSyncError).toBe("transition_unavailable");
  });

  it("tarefa apagada no Jira: failed com not_found na última tentativa", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready", { tracker: null });
    await expect(run({ tenantId: t.tenantId, issueId: issue.id })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await run({ tenantId: t.tenantId, issueId: issue.id }, true)).toBe("failed");
    expect((await findIssue(ctx, t, issue.id)).externalSyncError).toBe("not_found");
  });

  it("credencial revogada ou Jira desconectado: failed na hora, sem novas tentativas", async () => {
    const revoked = await seedWorkflowTenant(ctx, "revoked");
    const a = await seedWorkflowIssue(ctx, revoked, "ready");
    expect(await run({ tenantId: revoked.tenantId, issueId: a.id })).toBe("failed");
    expect((await findIssue(ctx, revoked, a.id)).externalSyncError).toBe("revoked");

    const none = await seedWorkflowTenant(ctx, null);
    const b = await seedWorkflowIssue(ctx, none, "ready", { tracker: null });
    expect(await run({ tenantId: none.tenantId, issueId: b.id })).toBe("failed");
    expect((await findIssue(ctx, none, b.id)).externalSyncError).toBe("disconnected");
  });

  it("o estado muda durante a sincronização: aplica de novo com o estado novo antes de marcar synced", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_review", { tracker: { labels: [] } });
    let moved = false;
    // O tracker de verdade do fake, guardado antes de `create` ser envolvido.
    const realCreate = providers.issueTracker.create.bind(providers.issueTracker);
    const fakeTracker = () => realCreate({ siteId: t.siteId, accessToken: "fake-access:ok:1" });
    spyTracker({
      // A transição acontece enquanto o job fala com o Jira (depois de ter lido a tarefa).
      setLabels: async (key: string, labels: string[]) => {
        if (!moved) {
          moved = true;
          await db.withTenant(t.tenantId, async (tx) => {
            const current = (await issuesRepo.findById(tx, issue.id))!;
            await issuesRepo.applyTransition(tx, {
              issue: current,
              to: "spec_approved",
              effects: {},
              actor: { actorType: "user", actorId: t.userId },
              payload: {},
            });
          });
        }
        return fakeTracker().setLabels(key, labels);
      },
    });
    expect(await run({ tenantId: t.tenantId, issueId: issue.id })).toBe("synced");
    expect(trackerIssue(ctx, t, issue.externalKey).labels).toEqual(["ip:spec_approved"]);
    expect(await findIssue(ctx, t, issue.id)).toMatchObject({
      state: "spec_approved",
      externalSyncStatus: "synced",
    });
    const events = await eventsOf(ctx, t, "issue.external_synced", issue.id);
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({ state: "spec_approved" });
  });

  /** Spy de `getIssue` que transiciona a tarefa (para `to`) e falha na primeira chamada. */
  function transitionThenFail(
    t: { tenantId: string; userId: string },
    issueId: string,
    to: "spec_approved",
  ) {
    let calls = 0;
    const realCreate = providers.issueTracker.create.bind(providers.issueTracker);
    return {
      calls: () => calls,
      overrides: (siteId: string, failAgain: boolean) => ({
        getIssue: async (key: string) => {
          calls += 1;
          if (calls === 1) {
            await db.withTenant(t.tenantId, async (tx) => {
              const current = (await issuesRepo.findById(tx, issueId))!;
              await issuesRepo.applyTransition(tx, {
                issue: current,
                to,
                effects: {},
                actor: { actorType: "user", actorId: t.userId },
                payload: {},
              });
            });
          }
          if (calls === 1 || failAgain) throw new IntegrationError("unavailable", "fora do ar");
          return realCreate({ siteId, accessToken: "fake-access:ok:1" }).getIssue(key);
        },
      }),
    };
  }

  it("o estado muda enquanto a última tentativa falha: o estado novo não herda a falha e é sincronizado", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_review", { tracker: { labels: [] } });
    const spy = transitionThenFail(t, issue.id, "spec_approved");
    spyTracker(spy.overrides(t.siteId, false));
    expect(await run({ tenantId: t.tenantId, issueId: issue.id }, true)).toBe("synced");
    expect(spy.calls()).toBe(2);
    expect(await findIssue(ctx, t, issue.id)).toMatchObject({
      state: "spec_approved",
      externalSyncStatus: "synced",
      externalSyncError: null,
    });
    expect(await eventsOf(ctx, t, "issue.external_sync_failed", issue.id)).toEqual([]);
  });

  it("o estado muda enquanto a última tentativa falha e o Jira continua fora: a tarefa fica pending para a varredura", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_review", { tracker: { labels: [] } });
    const spy = transitionThenFail(t, issue.id, "spec_approved");
    spyTracker(spy.overrides(t.siteId, true));
    await expect(run({ tenantId: t.tenantId, issueId: issue.id }, true)).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(await findIssue(ctx, t, issue.id)).toMatchObject({
      state: "spec_approved",
      externalSyncStatus: "pending",
    });
    expect(await eventsOf(ctx, t, "issue.external_sync_failed", issue.id)).toEqual([]);
  });

  it("dados do job fora do formato: ignora sem tocar no banco", async () => {
    const calls = spyTracker();
    expect(
      await processIssueSync({ ...ctx }, { tenantId: "x", issueId: 1 } as never, {
        lastAttempt: false,
      }),
    ).toBe("skipped");
    expect(calls).toEqual([]);
  });
});

describe("issue.sync terminado (segunda revisão independente)", () => {
  function workflowQueue() {
    const enqueued: unknown[][] = [];
    const deps = {
      ...ctx,
      enqueueIssueSync: async (...args: unknown[]) => {
        enqueued.push(args);
      },
    } as unknown as WorkerDeps;
    const queue = createQueues(deps).find((q) => q.name === WORKFLOW_QUEUE)!;
    const completed = (name: string, data: unknown) => queue.onCompleted!({ name, data } as Job);
    return { enqueued, completed };
  }

  it("transição gravada depois de o job marcar synced: ao terminar, a sincronização é reenfileirada", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready", { tracker: { labels: ["ip:ready"] } });
    const data = { tenantId: t.tenantId, issueId: issue.id };
    expect(await run(data)).toBe("synced");
    // A API grava a transição enquanto o job ainda está ativo: o enfileiramento dela não faz nada (mesmo id).
    await db.withTenant(t.tenantId, async (tx) => {
      const current = (await issuesRepo.findById(tx, issue.id))!;
      await issuesRepo.applyTransition(tx, {
        issue: current,
        to: "spec_generating",
        effects: { previousState: "ready" },
        actor: { actorType: "user", actorId: "dev" },
        payload: { trigger: "api" },
      });
    });
    const { enqueued, completed } = workflowQueue();
    await completed(ISSUE_SYNC_JOB, data);
    expect(enqueued).toEqual([[data]]);
  });

  it("tarefa synced, failed ou inexistente, outro job ou dados fora do formato: nada é enfileirado", async () => {
    const t = await seedWorkflowTenant(ctx);
    const synced = await seedWorkflowIssue(ctx, t, "ready", {
      issue: { externalSyncStatus: "synced" },
    });
    const failed = await seedWorkflowIssue(ctx, t, "ready", {
      issue: { externalSyncStatus: "failed", externalSyncError: "status_not_found" },
    });
    const pending = await seedWorkflowIssue(ctx, t, "ready");
    const { enqueued, completed } = workflowQueue();
    await completed(ISSUE_SYNC_JOB, { tenantId: t.tenantId, issueId: synced.id });
    await completed(ISSUE_SYNC_JOB, { tenantId: t.tenantId, issueId: failed.id });
    await completed(ISSUE_SYNC_JOB, { tenantId: t.tenantId, issueId: t.projectId });
    await completed(ISSUE_SYNC_JOB, { tenantId: "x", issueId: 1 });
    await completed(ISSUE_COMMENT_JOB, { tenantId: t.tenantId, issueId: pending.id });
    expect(enqueued).toEqual([]);
  });
});
