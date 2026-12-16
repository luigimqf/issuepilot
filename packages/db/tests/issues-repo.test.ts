// Repositório de tarefas e lookups sem tenant da feature 009, contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appendEvent,
  createDbClient,
  eventsRepo,
  identityRepo,
  issuesRepo,
  projectsRepo,
  webhookDeliveriesRepo,
  type DbClient,
} from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;

interface Tenant {
  tenantId: string;
  userId: string;
  projectId: string;
}

async function createTenant(): Promise<Tenant> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const projectId = randomUUID();
  const slug = `t-${tenantId.slice(0, 8)}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${tenantId}, ${`Tenant ${slug}`}, ${slug}, ${`org_${tenantId}`})`),
  );
  await client.withTenant(tenantId, async (tx) => {
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `ana-${slug}@exemplo.com`,
      name: "Ana",
    });
    await projectsRepo.insertProject(tx, { id: projectId, tenantId, name: "Pagamentos" });
  });
  return { tenantId, userId, projectId };
}

let n = 0;
async function seedIssue(
  t: Tenant,
  state: Parameters<typeof issuesRepo.insertIssue>[1]["state"],
  extra: Partial<Parameters<typeof issuesRepo.insertIssue>[1]> = {},
) {
  n += 1;
  return client.withTenant(t.tenantId, (tx) =>
    issuesRepo.insertIssue(tx, {
      id: randomUUID(),
      tenantId: t.tenantId,
      projectId: t.projectId,
      externalProvider: "jira",
      externalId: randomUUID(),
      externalKey: `PAG-${n}`,
      externalUrl: `https://acme.atlassian.net/browse/PAG-${n}`,
      title: `Tarefa ${n}`,
      issueType: "feature",
      state,
      ...extra,
    }),
  );
}

const actor = (t: Tenant) => ({ actorType: "user" as const, actorId: t.userId });

beforeAll(() => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
});

afterAll(async () => {
  await client.close();
});

describe("issuesRepo", () => {
  it("insere e acha pela chave; chave de outro tenant não aparece", async () => {
    const [acme, globex] = [await createTenant(), await createTenant()];
    const issue = await seedIssue(acme, "ready");
    expect(issue).toMatchObject({
      state: "ready",
      externalSyncStatus: "pending",
      gateIteration: 0,
    });
    const found = await client.withTenant(acme.tenantId, (tx) =>
      issuesRepo.findByKey(tx, issue.externalKey),
    );
    expect(found?.id).toBe(issue.id);
    const other = await client.withTenant(globex.tenantId, (tx) =>
      issuesRepo.findByKey(tx, issue.externalKey),
    );
    expect(other).toBeNull();
  });

  it("applyTransition muda o estado e grava issue.transitioned na mesma transação", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "ready", { externalSyncStatus: "synced" });
    const updated = await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.applyTransition(tx, {
        issue,
        to: "spec_generating",
        effects: { previousState: "ready" },
        actor: actor(t),
        payload: { trigger: "api" },
      }),
    );
    expect(updated).toMatchObject({
      state: "spec_generating",
      previousState: "ready",
      externalSyncStatus: "pending",
      externalSyncError: null,
    });
    expect(updated!.stateChangedAt.getTime()).toBeGreaterThanOrEqual(
      issue.stateChangedAt.getTime(),
    );
    const events = await client.withTenant(t.tenantId, (tx) =>
      eventsRepo.listEventsByType(tx, "issue.transitioned"),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      issueId: issue.id,
      projectId: t.projectId,
      fromState: "ready",
      toState: "spec_generating",
      actorType: "user",
      actorId: t.userId,
      payload: { trigger: "api" },
    });
  });

  it("falha depois da transição desfaz o estado e o evento", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "ready");
    await expect(
      client.withTenant(t.tenantId, async (tx) => {
        await issuesRepo.applyTransition(tx, {
          issue,
          to: "spec_generating",
          effects: {},
          actor: actor(t),
          payload: {},
        });
        throw new Error("falha simulada");
      }),
    ).rejects.toThrow("falha simulada");
    const after = await client.withTenant(t.tenantId, async (tx) => ({
      issue: await issuesRepo.findById(tx, issue.id),
      events: await eventsRepo.listEventsByType(tx, "issue.transitioned"),
    }));
    expect(after.issue?.state).toBe("ready");
    expect(after.events).toHaveLength(0);
  });

  it("duas transições a partir da mesma leitura: só uma vence e só um evento é gravado", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "spec_review");
    const attempt = (to: "spec_approved" | "spec_generating") =>
      client.withTenant(t.tenantId, (tx) =>
        issuesRepo.applyTransition(tx, { issue, to, effects: {}, actor: actor(t), payload: {} }),
      );
    const results = await Promise.all([attempt("spec_approved"), attempt("spec_generating")]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    const events = await client.withTenant(t.tenantId, (tx) =>
      eventsRepo.listEventsByType(tx, "issue.transitioned"),
    );
    expect(events).toHaveLength(1);
  });

  it("efeitos: zera gate_iteration e limpa previous_state", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "impl_review", { gateIteration: 2, previousState: "ready" });
    const updated = await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.applyTransition(tx, {
        issue,
        to: "implementing",
        effects: { resetGateIteration: true, previousState: null },
        actor: actor(t),
        payload: {},
      }),
    );
    expect(updated).toMatchObject({ gateIteration: 0, previousState: null });
  });

  it("markSyncResult só grava se o estado não mudou desde a leitura", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "spec_review");
    const moved = await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.applyTransition(tx, {
        issue,
        to: "spec_approved",
        effects: {},
        actor: actor(t),
        payload: {},
      }),
    );
    const stale = await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.markSyncResult(tx, issue, { status: "synced" }),
    );
    expect(stale).toBe(false);
    const fresh = await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.markSyncResult(tx, moved!, { status: "failed", error: "status_not_found" }),
    );
    expect(fresh).toBe(true);
    const row = await client.withTenant(t.tenantId, (tx) => issuesRepo.findById(tx, issue.id));
    expect(row).toMatchObject({
      externalSyncStatus: "failed",
      externalSyncError: "status_not_found",
      lastSyncedAt: null,
    });
    await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.markSyncResult(tx, row!, { status: "synced" }),
    );
    const synced = await client.withTenant(t.tenantId, (tx) => issuesRepo.findById(tx, issue.id));
    expect(synced).toMatchObject({ externalSyncStatus: "synced", externalSyncError: null });
    expect(synced!.lastSyncedAt).toBeInstanceOf(Date);
  });

  it("falhas por escopo: reenfileirar devolve as tarefas a pending; estados com status apagado", async () => {
    const t = await createTenant();
    const otherProject = randomUUID();
    await client.withTenant(t.tenantId, (tx) =>
      projectsRepo.insertProject(tx, { id: otherProject, tenantId: t.tenantId, name: "CRM" }),
    );
    const failed = { externalSyncStatus: "failed" as const };
    const a = await seedIssue(t, "spec_approved", {
      ...failed,
      externalSyncError: "status_not_found",
    });
    await seedIssue(t, "done", { ...failed, externalSyncError: "status_not_found" });
    await seedIssue(t, "implementing", { ...failed, externalSyncError: "transition_unavailable" });
    const b = await seedIssue(t, "spec_approved", {
      ...failed,
      externalSyncError: "status_not_found",
      projectId: otherProject,
    });
    const stale = (projectId: string | null) =>
      client.withTenant(t.tenantId, (tx) => issuesRepo.listStaleMappedStates(tx, projectId));
    const byJson = (x: object, y: object) => JSON.stringify(x).localeCompare(JSON.stringify(y));
    expect((await stale(null)).sort(byJson)).toEqual(
      [
        { projectId: t.projectId, state: "done" },
        { projectId: t.projectId, state: "spec_approved" },
        { projectId: otherProject, state: "spec_approved" },
      ].sort(byJson),
    );
    expect(await stale(otherProject)).toEqual([
      { projectId: otherProject, state: "spec_approved" },
    ]);

    const requeued = await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.requeueFailedSync(tx, otherProject),
    );
    expect(requeued).toEqual([b.id]);
    const all = await client.withTenant(t.tenantId, (tx) => issuesRepo.requeueFailedSync(tx, null));
    expect(all).toHaveLength(3);
    expect(all).toContain(a.id);
    expect(await stale(null)).toEqual([]);
  });

  it("markSyncPending: divergência detectada devolve a tarefa sincronizada a pending", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "implementing", { externalSyncStatus: "synced" });
    await client.withTenant(t.tenantId, (tx) => issuesRepo.markSyncPending(tx, issue.id));
    const row = await client.withTenant(t.tenantId, (tx) => issuesRepo.findById(tx, issue.id));
    expect(row?.externalSyncStatus).toBe("pending");
  });
});

describe("lookups sem tenant (funções SECURITY DEFINER)", () => {
  it("timeout: só tarefas em spec_generating desde antes do corte, com tenant e id", async () => {
    const t = await createTenant();
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const stuck = await seedIssue(t, "spec_generating", { stateChangedAt: old });
    const recent = await seedIssue(t, "spec_generating");
    const otherState = await seedIssue(t, "ready", { stateChangedAt: old });
    const rows = await client.listTimedOutSpecGenerating(new Date(Date.now() - 2 * 60 * 60 * 1000));
    const mine = rows.filter((r) => r.tenantId === t.tenantId);
    expect(mine).toEqual([{ tenantId: t.tenantId, issueId: stuck.id }]);
    expect(mine.map((r) => r.issueId)).not.toContain(recent.id);
    expect(mine.map((r) => r.issueId)).not.toContain(otherState.id);
  });

  it("sincronização pendente: só pending sem mudança desde antes do corte", async () => {
    const t = await createTenant();
    const pending = await seedIssue(t, "ready");
    await seedIssue(t, "ready", { externalSyncStatus: "synced" });
    const future = new Date(Date.now() + 60_000);
    const rows = (await client.listIssuesPendingSync(future)).filter(
      (r) => r.tenantId === t.tenantId,
    );
    expect(rows).toEqual([{ tenantId: t.tenantId, issueId: pending.id }]);
    const past = new Date(Date.now() - 60_000);
    expect(
      (await client.listIssuesPendingSync(past)).filter((r) => r.tenantId === t.tenantId),
    ).toEqual([]);
  });

  it("integrações do Jira pelo site e pelo webhook: sem site ou sem id, nenhuma", async () => {
    expect(await client.findJiraIntegrationsByWebhook(randomUUID(), ["1"])).toEqual([]);
    expect(await client.findJiraIntegrationsByWebhook(randomUUID(), [])).toEqual([]);
  });

  it("retenção: apaga só as entregas mais antigas que o corte, de qualquer tenant", async () => {
    const [acme, globex] = [await createTenant(), await createTenant()];
    const ids: Record<string, string> = {};
    for (const t of [acme, globex]) {
      for (const age of ["old", "new"]) {
        const deliveryId = `${age}-${randomUUID()}`;
        ids[`${t.tenantId}-${age}`] = deliveryId;
        await client.withTenant(t.tenantId, async (tx) => {
          const id = await webhookDeliveriesRepo.insertDelivery(tx, {
            id: randomUUID(),
            tenantId: t.tenantId,
            provider: "github",
            deliveryId,
            eventType: "ping",
            status: "ignored",
          });
          if (age === "old") {
            await tx.execute(rawSql`
              update webhook_deliveries set received_at = now() - interval '31 days' where id = ${id}`);
          }
        });
      }
    }
    // Corte de 30 dias e 12 h: só as entregas de 31 dias deste teste (e outras tão antigas quanto) saem.
    const deleted = await client.purgeWebhookDeliveries(
      new Date(Date.now() - 30.5 * 24 * 60 * 60 * 1000),
    );
    expect(deleted).toBeGreaterThanOrEqual(2);
    for (const t of [acme, globex]) {
      const find = (age: string) =>
        client.withTenant(t.tenantId, (tx) =>
          webhookDeliveriesRepo.findDelivery(tx, "github", ids[`${t.tenantId}-${age}`]!),
        );
      expect(await find("old")).toBeNull();
      expect(await find("new")).toMatchObject({ status: "ignored" });
    }
  });
});

describe("entrada na pipeline (feature 010)", () => {
  it("insertIssue grava o resultado da DoR, os campos faltando e a edição no tracker", async () => {
    const t = await createTenant();
    const edited = new Date("2026-12-10T12:00:00.000Z");
    const issue = await seedIssue(t, "needs_info", {
      dorResult: "missing_fields",
      dorMissingFields: ["Critérios de aceite"],
      externalUpdatedAt: edited,
      priority: "High",
      assigneeUserId: t.userId,
    });
    expect(issue).toMatchObject({
      dorResult: "missing_fields",
      dorMissingFields: ["Critérios de aceite"],
      externalUpdatedAt: edited,
      priority: "High",
      assigneeUserId: t.userId,
    });
    expect(issue.externalSyncRequestedAt).toBeInstanceOf(Date);
  });

  it("dor_result só aceita os valores do catálogo", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "ready");
    await expect(
      client.withTenant(t.tenantId, (tx) =>
        tx.execute(rawSql`update issues set dor_result = 'talvez' where id = ${issue.id}`),
      ),
    ).rejects.toThrow();
  });

  it("updateMirror muda o espelho e a DoR sem mexer no estado nem no pedido de sincronização", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "spec_review", { externalSyncStatus: "synced" });
    const edited = new Date("2026-12-10T15:30:00.000Z");
    const updated = await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.updateMirror(tx, issue.id, {
        title: "Pagar com Pix e boleto",
        issueType: "bug",
        priority: "Highest",
        assigneeUserId: t.userId,
        externalUrl: "https://acme.atlassian.net/browse/PAG-1",
        externalUpdatedAt: edited,
        dorResult: "passed",
        dorMissingFields: [],
      }),
    );
    expect(updated).toMatchObject({
      title: "Pagar com Pix e boleto",
      issueType: "bug",
      priority: "Highest",
      assigneeUserId: t.userId,
      externalUpdatedAt: edited,
      dorResult: "passed",
      state: "spec_review",
      externalSyncStatus: "synced",
    });
    expect(updated!.externalSyncRequestedAt.getTime()).toBe(
      issue.externalSyncRequestedAt.getTime(),
    );
    expect(updated!.stateChangedAt.getTime()).toBe(issue.stateChangedAt.getTime());
    // Chave ausente fica como está.
    const partial = await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.updateMirror(tx, issue.id, { title: "Só o título" }),
    );
    expect(partial).toMatchObject({
      title: "Só o título",
      priority: "Highest",
      dorResult: "passed",
    });
  });

  it("editar o espelho não adia a varredura das sincronizações pendentes", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "ready");
    const requested = new Date(Date.now() - 20 * 60_000);
    await client.withTenant(t.tenantId, (tx) =>
      tx.execute(
        rawSql`update issues set external_sync_requested_at = ${requested.toISOString()}::timestamptz where id = ${issue.id}`,
      ),
    );
    await client.withTenant(t.tenantId, (tx) =>
      issuesRepo.updateMirror(tx, issue.id, { title: "Editada agora" }),
    );
    const cutoff = new Date(Date.now() - 15 * 60_000);
    const mine = (await client.listIssuesPendingSync(cutoff)).filter(
      (r) => r.tenantId === t.tenantId,
    );
    expect(mine).toEqual([{ tenantId: t.tenantId, issueId: issue.id }]);
  });

  it("transição, divergência e mapeamento salvo renovam o pedido de sincronização", async () => {
    const t = await createTenant();
    const old = new Date(Date.now() - 60 * 60_000).toISOString();
    const age = (id: string) =>
      client.withTenant(t.tenantId, (tx) =>
        tx.execute(
          rawSql`update issues set external_sync_requested_at = ${old}::timestamptz where id = ${id}`,
        ),
      );
    const recent = async (id: string) => {
      const row = await client.withTenant(t.tenantId, (tx) => issuesRepo.findById(tx, id));
      return Date.now() - row!.externalSyncRequestedAt.getTime() < 60_000;
    };

    const moved = await seedIssue(t, "needs_info");
    await age(moved.id);
    await client.withTenant(t.tenantId, async (tx) => {
      const issue = (await issuesRepo.findById(tx, moved.id))!;
      await issuesRepo.applyTransition(tx, {
        issue,
        to: "ready",
        effects: {},
        actor: { actorType: "system", actorId: "worker:issue.intake" },
        payload: { trigger: "dor" },
      });
    });
    expect(await recent(moved.id)).toBe(true);

    const diverged = await seedIssue(t, "ready", { externalSyncStatus: "synced" });
    await age(diverged.id);
    await client.withTenant(t.tenantId, (tx) => issuesRepo.markSyncPending(tx, diverged.id));
    expect(await recent(diverged.id)).toBe(true);

    const failed = await seedIssue(t, "ready", { externalSyncStatus: "failed" });
    await age(failed.id);
    await client.withTenant(t.tenantId, (tx) => issuesRepo.requeueFailedSync(tx, null));
    expect(await recent(failed.id)).toBe(true);
  });

  it("listIssues: filtros, projetos permitidos, paginação e ordem estável", async () => {
    const t = await createTenant();
    const otherProject = randomUUID();
    const otherUser = randomUUID();
    await client.withTenant(t.tenantId, async (tx) => {
      await projectsRepo.insertProject(tx, {
        id: otherProject,
        tenantId: t.tenantId,
        name: "Financeiro",
      });
      await identityRepo.insertUser(tx, {
        id: otherUser,
        tenantId: t.tenantId,
        workosUserId: `user_${otherUser}`,
        email: `bia-${otherUser}@exemplo.com`,
        name: "Bia",
      });
    });
    const mine = { assigneeUserId: t.userId };
    const readyBug = await seedIssue(t, "ready", { ...mine, issueType: "bug" });
    const readyFeature = await seedIssue(t, "ready", mine);
    const needsInfoBug = await seedIssue(t, "needs_info", { ...mine, issueType: "bug" });
    const fromOther = await seedIssue(t, "ready", { assigneeUserId: otherUser, issueType: "bug" });
    const unassigned = await seedIssue(t, "ready", { issueType: "bug" });
    const elsewhere = await seedIssue(t, "ready", {
      ...mine,
      issueType: "bug",
      projectId: otherProject,
    });

    const list = (filter: Partial<Parameters<typeof issuesRepo.listIssues>[1]>) =>
      client.withTenant(t.tenantId, (tx) =>
        issuesRepo.listIssues(tx, { projectIds: null, page: 1, pageSize: 50, ...filter }),
      );
    const ids = async (filter: Partial<Parameters<typeof issuesRepo.listIssues>[1]>) =>
      (await list(filter)).rows.map((row) => row.id).sort();

    expect(await ids({})).toEqual(
      [readyBug, readyFeature, needsInfoBug, fromOther, unassigned, elsewhere]
        .map((i) => i.id)
        .sort(),
    );
    expect(await ids({ assigneeUserId: t.userId, states: ["ready"], types: ["bug"] })).toEqual(
      [readyBug.id, elsewhere.id].sort(),
    );
    expect(
      await ids({ assigneeUserId: t.userId, states: ["ready", "needs_info"], types: ["bug"] }),
    ).toEqual([readyBug.id, needsInfoBug.id, elsewhere.id].sort());
    // Só os projetos permitidos; lista vazia de projetos não devolve nada.
    expect(await ids({ assigneeUserId: t.userId, projectIds: [t.projectId] })).toEqual(
      [readyBug.id, readyFeature.id, needsInfoBug.id].sort(),
    );
    expect(await ids({ projectIds: [] })).toEqual([]);
    expect(await ids({ projectId: otherProject })).toEqual([elsewhere.id]);
    expect(await ids({ projectIds: [t.projectId], projectId: otherProject })).toEqual([]);

    const firstPage = await list({ pageSize: 4 });
    const secondPage = await list({ pageSize: 4, page: 2 });
    expect(firstPage.total).toBe(6);
    expect(firstPage.rows).toHaveLength(4);
    expect(secondPage.rows).toHaveLength(2);
    expect(new Set([...firstPage.rows, ...secondPage.rows].map((row) => row.id)).size).toBe(6);
  });

  it("listIssues e findVisibleByKey não enxergam outro tenant nem projeto fora da lista", async () => {
    const [acme, globex] = [await createTenant(), await createTenant()];
    const issue = await seedIssue(acme, "ready");
    const fromGlobex = await client.withTenant(globex.tenantId, (tx) =>
      issuesRepo.listIssues(tx, { projectIds: null, page: 1, pageSize: 50 }),
    );
    expect(fromGlobex.rows).toEqual([]);
    const visible = (tenantId: string, projectIds: string[] | null) =>
      client.withTenant(tenantId, (tx) =>
        issuesRepo.findVisibleByKey(tx, issue.externalKey, projectIds),
      );
    expect((await visible(acme.tenantId, null))?.id).toBe(issue.id);
    expect((await visible(acme.tenantId, [acme.projectId]))?.id).toBe(issue.id);
    expect(await visible(acme.tenantId, [randomUUID()])).toBeNull();
    expect(await visible(acme.tenantId, [])).toBeNull();
    expect(await visible(globex.tenantId, null)).toBeNull();
  });
});

describe("conta do tracker e tipo não suportado (feature 010)", () => {
  it("vínculo por e-mail: só usuário ativo e sem conta; e-mail sem diferenciar maiúsculas", async () => {
    const t = await createTenant();
    const user = await client.withTenant(t.tenantId, (tx) =>
      identityRepo.findUserById(tx, t.userId),
    );
    const link = (accountId: string, email: string) =>
      client.withTenant(t.tenantId, (tx) =>
        identityRepo.linkTrackerAccount(tx, { accountId, accountName: "Ana", email }),
      );

    expect(await link("acc-x", "ninguem@exemplo.com")).toBeNull();
    const linked = await link("acc-ana", user!.email.toUpperCase());
    expect(linked).toMatchObject({ id: t.userId, issueTrackerAccountId: "acc-ana" });
    // Já vinculada: outra conta com o mesmo e-mail não troca o vínculo.
    expect(await link("acc-outra", user!.email)).toBeNull();
    const found = await client.withTenant(t.tenantId, (tx) =>
      identityRepo.findUserByTrackerAccount(tx, "acc-ana"),
    );
    expect(found?.id).toBe(t.userId);
    expect(
      await client.withTenant(t.tenantId, (tx) =>
        identityRepo.findUserByTrackerAccount(tx, "acc-outra"),
      ),
    ).toBeNull();
  });

  it("usuário desativado não é vinculado nem achado pela conta; outro tenant não enxerga", async () => {
    const [acme, globex] = [await createTenant(), await createTenant()];
    const user = await client.withTenant(acme.tenantId, (tx) =>
      identityRepo.findUserById(tx, acme.userId),
    );
    await client.withTenant(acme.tenantId, (tx) =>
      identityRepo.updateUser(tx, acme.userId, { status: "deactivated" }),
    );
    expect(
      await client.withTenant(acme.tenantId, (tx) =>
        identityRepo.linkTrackerAccount(tx, {
          accountId: "acc-ana",
          accountName: "Ana",
          email: user!.email,
        }),
      ),
    ).toBeNull();
    await client.withTenant(acme.tenantId, (tx) =>
      identityRepo.updateUser(tx, acme.userId, {
        status: "active",
        issueTrackerAccountId: "acc-ana",
      }),
    );
    expect(
      await client.withTenant(globex.tenantId, (tx) =>
        identityRepo.findUserByTrackerAccount(tx, "acc-ana"),
      ),
    ).toBeNull();
    await client.withTenant(acme.tenantId, (tx) =>
      identityRepo.updateUser(tx, acme.userId, { status: "deactivated" }),
    );
    expect(
      await client.withTenant(acme.tenantId, (tx) =>
        identityRepo.findUserByTrackerAccount(tx, "acc-ana"),
      ),
    ).toBeNull();
  });

  it("listUsersByIds devolve só os pedidos; lista vazia não consulta", async () => {
    const t = await createTenant();
    const rows = await client.withTenant(t.tenantId, (tx) =>
      identityRepo.listUsersByIds(tx, [t.userId, randomUUID()]),
    );
    expect(rows.map((row) => row.id)).toEqual([t.userId]);
    expect(
      await client.withTenant(t.tenantId, (tx) => identityRepo.listUsersByIds(tx, [])),
    ).toEqual([]);
  });

  it("hasIntakeSkipped acha o evento pelo id externo da tarefa, só no próprio tenant", async () => {
    const [acme, globex] = [await createTenant(), await createTenant()];
    const has = (tenantId: string, externalId: string) =>
      client.withTenant(tenantId, (tx) => eventsRepo.hasIntakeSkipped(tx, "jira", externalId));
    expect(await has(acme.tenantId, "10042")).toBe(false);
    await client.withTenant(acme.tenantId, (tx) =>
      appendEvent(tx, {
        tenantId: acme.tenantId,
        eventType: "issue.intake_skipped",
        actorType: "system",
        actorId: "worker:issue.intake",
        projectId: acme.projectId,
        payload: {
          provider: "jira",
          externalId: "10042",
          externalKey: "PAG-42",
          reason: "unmapped_type",
        },
      }),
    );
    expect(await has(acme.tenantId, "10042")).toBe(true);
    expect(await has(acme.tenantId, "10043")).toBe(false);
    expect(await has(globex.tenantId, "10042")).toBe(false);
  });

  it("hasIssueEventForDelivery acha o evento da tarefa pela entrega, só no próprio tenant", async () => {
    const [acme, globex] = [await createTenant(), await createTenant()];
    const issue = await seedIssue(acme, "ready");
    const [delivery, other] = [randomUUID(), randomUUID()];
    const has = (
      tenantId: string,
      input: { issueId: string; deliveryId: string; eventType?: string },
    ) =>
      client.withTenant(tenantId, (tx) =>
        eventsRepo.hasIssueEventForDelivery(tx, {
          eventType: "issue.opt_in_label_removed",
          ...input,
        }),
      );
    expect(await has(acme.tenantId, { issueId: issue.id, deliveryId: delivery })).toBe(false);
    await client.withTenant(acme.tenantId, (tx) =>
      appendEvent(tx, {
        tenantId: acme.tenantId,
        eventType: "issue.opt_in_label_removed",
        actorType: "webhook",
        actorId: "jira",
        projectId: acme.projectId,
        issueId: issue.id,
        payload: { state: "ready", deliveryId: delivery },
      }),
    );
    expect(await has(acme.tenantId, { issueId: issue.id, deliveryId: delivery })).toBe(true);
    expect(await has(acme.tenantId, { issueId: issue.id, deliveryId: other })).toBe(false);
    expect(
      await has(acme.tenantId, {
        issueId: issue.id,
        deliveryId: delivery,
        eventType: "issue.dor_validated",
      }),
    ).toBe(false);
    expect(await has(globex.tenantId, { issueId: issue.id, deliveryId: delivery })).toBe(false);
  });

  it("findByExternalId com lock: outra transação que muda a linha espera o commit", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t, "ready");
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holder = client.withTenant(t.tenantId, async (tx) => {
      await issuesRepo.findByExternalId(tx, "jira", issue.externalId, { lock: "update" });
      locked();
      await held;
    });
    await isLocked;
    let updated = false;
    const writer = client
      .withTenant(t.tenantId, (tx) => issuesRepo.updateMirror(tx, issue.id, { title: "Outro" }))
      .then(() => {
        updated = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(updated).toBe(false);
    release();
    await Promise.all([holder, writer]);
    expect(updated).toBe(true);
  });
});
