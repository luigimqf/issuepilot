// Feature 009: "Mapeamento de status desatualizado" na saúde da configuração e o reenfileiramento das
// sincronizações que falharam quando o mapeamento é salvo.
import { healthReportSchema } from "@issue-pilot/contracts";
import { statusMappingsRepo } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  findIssue,
  seedIssue,
  seedTenant,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

const newTenant = () =>
  seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos", "CRM"],
    users: { admin: { roles: [{ roleKey: "tenant_admin" }] } },
  });

/** Sobreposição do projeto com um status que o Jira não tem mais. */
const mapStale = (
  tenant: SeededTenant,
  project: string,
  state: "spec_approved" | "done",
  name: string,
) =>
  t.db.withTenant(tenant.id, (tx) =>
    statusMappingsRepo.replaceStatusMappings(
      tx,
      { tenantId: tenant.id, projectId: tenant.projects[project]! },
      [
        {
          id: uuidv7(),
          state,
          externalStatus: `9${state.length}999`,
          externalStatusName: name,
          labels: [`ip:${state}`],
        },
      ],
    ),
  );

async function syncCheck(tenant: SeededTenant, query = "") {
  const res = await call(t.baseUrl, "GET", `/config-health${query}`, {
    token: tenant.users.admin!.token,
  });
  expect(res.status).toBe(200);
  const checks = healthReportSchema.parse(res.body).checks;
  const keys = checks.map((c) => c.key);
  expect(keys.indexOf("integrations.status_sync")).toBe(
    keys.indexOf("integrations.status_mapping") + 1,
  );
  return checks.find((c) => c.key === "integrations.status_sync")!;
}

const failed = { externalSyncStatus: "failed" as const };

describe("saúde: integrations.status_sync", () => {
  it("sem falha de sincronização, o item está ok", async () => {
    const acme = await newTenant();
    await seedIssue(t.db, acme, "Pagamentos", "ready");
    expect(await syncCheck(acme)).toMatchObject({
      status: "ok",
      title: "Status do Jira em dia",
      message: "Status do Jira em dia",
      blocking: false,
    });
  });

  it("status mapeado apagado no Jira: aviso com o nome do status e o link do mapeamento", async () => {
    const acme = await newTenant();
    await mapStale(acme, "Pagamentos", "spec_approved", "Aprovado antigo");
    await seedIssue(t.db, acme, "Pagamentos", "spec_approved", {
      ...failed,
      externalSyncError: "status_not_found",
    });
    const projectId = acme.projects.Pagamentos;
    for (const query of ["", `?projectId=${projectId}`]) {
      const check = await syncCheck(acme, query);
      expect(check, query).toMatchObject({
        status: "warning",
        blocking: false,
        message:
          'Mapeamento de status desatualizado: o status "Aprovado antigo" não existe mais no Jira.',
        nextStep: "Atualize o mapeamento em Mapeamento de status.",
      });
      expect(check.resolveUrl).toMatch(/\/mapeamento-de-status$/);
    }
    // No escopo de outro projeto, a falha não aparece.
    expect(await syncCheck(acme, `?projectId=${acme.projects.CRM}`)).toMatchObject({
      status: "ok",
    });
  });

  it("outras falhas permanentes não viram item; com dois status, cita o primeiro da pipeline", async () => {
    const acme = await newTenant();
    await seedIssue(t.db, acme, "Pagamentos", "implementing", {
      ...failed,
      externalSyncError: "transition_unavailable",
    });
    await seedIssue(t.db, acme, "Pagamentos", "ready", {
      ...failed,
      externalSyncError: "not_found",
    });
    expect(await syncCheck(acme)).toMatchObject({ status: "ok" });

    await mapStale(acme, "Pagamentos", "done", "Fechado");
    await mapStale(acme, "CRM", "spec_approved", "Aprovado antigo");
    await seedIssue(t.db, acme, "Pagamentos", "done", {
      ...failed,
      externalSyncError: "status_not_found",
    });
    await seedIssue(t.db, acme, "CRM", "spec_approved", {
      ...failed,
      externalSyncError: "status_not_found",
      externalKey: `CRM-${Date.now()}`,
    });
    expect((await syncCheck(acme)).message).toContain('"Aprovado antigo"');
    expect((await syncCheck(acme, `?projectId=${acme.projects.Pagamentos}`)).message).toContain(
      '"Fechado"',
    );
  });
});

describe("PUT /status-mappings reenfileira as sincronizações que falharam", () => {
  it("salvar o mapeamento do projeto: as tarefas failed dele voltam a pending e ganham job; o item some", async () => {
    const acme = await newTenant();
    await mapStale(acme, "Pagamentos", "spec_approved", "Aprovado antigo");
    const stale = await seedIssue(t.db, acme, "Pagamentos", "spec_approved", {
      ...failed,
      externalSyncError: "status_not_found",
    });
    const other = await seedIssue(t.db, acme, "CRM", "implementing", {
      ...failed,
      externalSyncError: "transition_unavailable",
      externalKey: `CRM-${Date.now()}`,
    });
    const synced = await seedIssue(t.db, acme, "Pagamentos", "ready");
    const projectId = acme.projects.Pagamentos!;

    const saved = await call(t.baseUrl, "PUT", "/status-mappings", {
      token: acme.users.admin!.token,
      body: { projectId, mappings: [{ state: "spec_approved", labels: ["ip:spec-approved"] }] },
    });
    expect(saved.status).toBe(200);

    expect(await findIssue(t.db, acme.id, stale.id)).toMatchObject({
      externalSyncStatus: "pending",
      externalSyncError: null,
    });
    expect(t.workflowQueue.syncFor(stale.id)).toEqual([{ tenantId: acme.id, issueId: stale.id }]);
    // Outro projeto e tarefa em dia ficam como estavam.
    expect((await findIssue(t.db, acme.id, other.id))?.externalSyncStatus).toBe("failed");
    expect(t.workflowQueue.syncFor(other.id)).toEqual([]);
    expect(t.workflowQueue.syncFor(synced.id)).toEqual([]);
    expect(await syncCheck(acme, `?projectId=${projectId}`)).toMatchObject({ status: "ok" });
  });

  it("salvar o padrão do tenant reenfileira as tarefas failed de todos os projetos", async () => {
    const acme = await newTenant();
    const a = await seedIssue(t.db, acme, "Pagamentos", "ready", {
      ...failed,
      externalSyncError: "unavailable",
    });
    const b = await seedIssue(t.db, acme, "CRM", "ready", {
      ...failed,
      externalSyncError: "status_not_found",
      externalKey: `CRM-${Date.now()}`,
    });
    const current = await call<{ data: Array<{ state: string; labels: string[] }> }>(
      t.baseUrl,
      "GET",
      "/status-mappings",
      { token: acme.users.admin!.token },
    );
    const saved = await call(t.baseUrl, "PUT", "/status-mappings", {
      token: acme.users.admin!.token,
      body: { mappings: current.body.data.map((m) => ({ state: m.state, labels: m.labels })) },
    });
    expect(saved.status).toBe(200);
    for (const issue of [a, b]) {
      expect((await findIssue(t.db, acme.id, issue.id))?.externalSyncStatus).toBe("pending");
      expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
    }
  });
});
