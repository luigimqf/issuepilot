// Repositório de overrides (feature 012), contra Postgres real.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { overridesRepo, type DbClient } from "../src/index.js";
import {
  createTenant,
  openClient,
  seedFeedback,
  seedIssue,
  type Tenant,
} from "./feedback-helpers.js";

let client: DbClient;
let t: Tenant;

beforeAll(async () => {
  client = openClient();
  t = await createTenant(client);
});
afterAll(async () => {
  await client.close();
});

const inTenant = <T>(fn: Parameters<DbClient["withTenant"]>[1]) =>
  client.withTenant(t.tenantId, fn) as Promise<T>;

type OverrideInsert = Parameters<typeof overridesRepo.insertOverrides>[1][number];

const request = (feedbackId: string, target: Partial<OverrideInsert> = {}): OverrideInsert => ({
  id: randomUUID(),
  tenantId: t.tenantId,
  feedbackId,
  ruleVersionId: t.ruleVersionId,
  documentVersionId: null,
  explanation: "Loga o CPF.",
  requestedBy: t.userId,
  justification: "exigência do cliente",
  ...target,
});

async function seedRequests(projectId = t.projectId) {
  const issue = await seedIssue(client, t, "spec_review", projectId);
  const feedback = await seedFeedback(client, t, issue.id);
  const rows = await inTenant<Array<{ id: string; status: string }>>((tx) =>
    overridesRepo.insertOverrides(tx, [
      request(feedback.id),
      request(feedback.id, { ruleVersionId: null, documentVersionId: t.documentVersionId }),
    ]),
  );
  return { issue, feedback, rows };
}

describe("overridesRepo", () => {
  it("grava um pedido por conflito, todos requested", async () => {
    const { feedback, rows } = await seedRequests();
    expect(rows.map((row) => row.status)).toEqual(["requested", "requested"]);
    const listed = await inTenant<Array<{ id: string }>>((tx) =>
      overridesRepo.listByFeedbackIds(tx, [feedback.id]),
    );
    expect(listed.map((row) => row.id).sort()).toEqual(rows.map((row) => row.id).sort());
    expect(await inTenant((tx) => overridesRepo.listByFeedbackIds(tx, []))).toEqual([]);
  });

  it("decide só o que está requested", async () => {
    const { rows } = await seedRequests();
    const id = rows[0]!.id;
    const decided = await inTenant((tx) =>
      overridesRepo.decideOverride(tx, id, { status: "approved", decidedBy: t.leadId, note: null }),
    );
    expect(decided).toMatchObject({ status: "approved", decidedBy: t.leadId, decisionNote: null });
    expect((decided as { decidedAt: Date | null }).decidedAt).toBeInstanceOf(Date);
    expect(
      await inTenant((tx) =>
        overridesRepo.decideOverride(tx, id, {
          status: "denied",
          decidedBy: t.leadId,
          note: "não",
        }),
      ),
    ).toBeNull();
  });

  it("fecha os irmãos pendentes como negados, sem decisor", async () => {
    const { rows } = await seedRequests();
    const closed = await inTenant<Array<{ id: string; status: string; decidedBy: string | null }>>(
      (tx) => overridesRepo.closeRequested(tx, [rows[1]!.id, randomUUID()]),
    );
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ id: rows[1]!.id, status: "denied", decidedBy: null });
    expect(await inTenant((tx) => overridesRepo.closeRequested(tx, []))).toEqual([]);
  });

  it("acha o pedido com o feedback e a tarefa, com trava", async () => {
    const { issue, feedback, rows } = await seedRequests();
    const found = await inTenant((tx) =>
      overridesRepo.findOverride(tx, rows[0]!.id, { lock: "update" }),
    );
    expect(found).toMatchObject({
      override: { id: rows[0]!.id },
      feedback: { id: feedback.id, checkpoint: "plan" },
      issue: { id: issue.id, externalKey: issue.externalKey, projectId: t.projectId },
    });
    expect(await inTenant((tx) => overridesRepo.findOverride(tx, randomUUID()))).toBeNull();
  });

  it("lista por status e por projeto, do mais antigo para o mais novo, com limite", async () => {
    const mine = await seedRequests();
    const elsewhere = await seedRequests(t.otherProjectId);
    await inTenant((tx) =>
      overridesRepo.decideOverride(tx, mine.rows[1]!.id, {
        status: "denied",
        decidedBy: t.leadId,
        note: "use mascaramento",
      }),
    );
    const ids = (rows: Array<{ override: { id: string } }>) => rows.map((row) => row.override.id);
    const requested = await inTenant<Array<{ override: { id: string } }>>((tx) =>
      overridesRepo.listOverrides(tx, {
        status: "requested",
        projectIds: [t.projectId],
        limit: 200,
      }),
    );
    expect(ids(requested)).toContain(mine.rows[0]!.id);
    expect(ids(requested)).not.toContain(mine.rows[1]!.id);
    expect(ids(requested)).not.toContain(elsewhere.rows[0]!.id);
    const all = await inTenant<Array<{ override: { id: string; createdAt: Date } }>>((tx) =>
      overridesRepo.listOverrides(tx, { projectIds: null, limit: 200 }),
    );
    expect(ids(all)).toEqual(expect.arrayContaining([...ids(requested), elsewhere.rows[0]!.id]));
    const times = all.map((row) => row.override.createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(
      await inTenant((tx) => overridesRepo.listOverrides(tx, { projectIds: [], limit: 200 })),
    ).toEqual([]);
    expect(
      await inTenant<unknown[]>((tx) =>
        overridesRepo.listOverrides(tx, { projectIds: null, limit: 1 }),
      ),
    ).toHaveLength(1);
  });
});
