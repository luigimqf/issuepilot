// Repositório de mudanças de escopo (feature 012), contra Postgres real.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isUniqueViolation, scopeChangesRepo, specsRepo, type DbClient } from "../src/index.js";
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

async function seedChange(projectId = t.projectId) {
  const issue = await seedIssue(client, t, "needs_info", projectId);
  const feedback = await seedFeedback(client, t, issue.id, {
    outcome: "scope_change",
    conflicts: [],
  });
  const change = await inTenant<{ id: string; status: string }>((tx) =>
    scopeChangesRepo.insertScopeChange(tx, {
      id: randomUUID(),
      tenantId: t.tenantId,
      issueId: issue.id,
      feedbackId: feedback.id,
      affectedAcceptanceCriteria: ["AC-2"],
      explanation: "Remove o AC-2.",
      returnState: "spec_review",
    }),
  );
  return { issue, feedback, change };
}

describe("scopeChangesRepo", () => {
  it("nasce pendente, e só uma pendente por tarefa", async () => {
    const { issue, change } = await seedChange();
    expect(change.status).toBe("pending");
    const second = await seedFeedback(client, t, issue.id, {
      outcome: "scope_change",
      conflicts: [],
    });
    const again = inTenant((tx) =>
      scopeChangesRepo.insertScopeChange(tx, {
        id: randomUUID(),
        tenantId: t.tenantId,
        issueId: issue.id,
        feedbackId: second.id,
        affectedAcceptanceCriteria: ["AC-1"],
        explanation: "x",
        returnState: "spec_review",
      }),
    );
    await expect(again).rejects.toSatisfy((error) =>
      isUniqueViolation(error, "scope_changes_pending_issue_key"),
    );
  });

  it("decide só a pendente", async () => {
    const { change } = await seedChange();
    const decided = await inTenant((tx) =>
      scopeChangesRepo.decideScopeChange(tx, change.id, {
        status: "rejected",
        decidedBy: t.leadId,
        note: "o e-mail é exigência legal",
      }),
    );
    expect(decided).toMatchObject({
      status: "rejected",
      decidedBy: t.leadId,
      decisionNote: "o e-mail é exigência legal",
    });
    expect(
      await inTenant((tx) =>
        scopeChangesRepo.decideScopeChange(tx, change.id, {
          status: "approved",
          decidedBy: t.leadId,
          note: null,
        }),
      ),
    ).toBeNull();
  });

  it("resolve no tracker a pendente da tarefa, uma vez", async () => {
    const { issue, change } = await seedChange();
    expect(
      await inTenant((tx) => scopeChangesRepo.resolvePendingInTracker(tx, issue.id)),
    ).toMatchObject({ id: change.id, status: "resolved_in_tracker", decidedBy: null });
    expect(
      await inTenant((tx) => scopeChangesRepo.resolvePendingInTracker(tx, issue.id)),
    ).toBeNull();
    expect(await inTenant((tx) => scopeChangesRepo.findPendingByIssue(tx, issue.id))).toBeNull();
  });

  it("acha com o feedback e a tarefa, e por feedback", async () => {
    const { issue, feedback, change } = await seedChange();
    expect(
      await inTenant((tx) => scopeChangesRepo.findScopeChange(tx, change.id, { lock: "update" })),
    ).toMatchObject({
      scopeChange: { id: change.id },
      feedback: { id: feedback.id },
      issue: { id: issue.id, projectId: t.projectId },
    });
    expect(await inTenant((tx) => scopeChangesRepo.findScopeChange(tx, randomUUID()))).toBeNull();
    const byFeedback = await inTenant<Array<{ id: string }>>((tx) =>
      scopeChangesRepo.listByFeedbackIds(tx, [feedback.id]),
    );
    expect(byFeedback.map((row) => row.id)).toEqual([change.id]);
    expect(await inTenant((tx) => scopeChangesRepo.findPendingByIssue(tx, issue.id))).toMatchObject(
      {
        id: change.id,
      },
    );
  });

  it("lista por status e por projeto, da mais antiga para a mais nova", async () => {
    const mine = await seedChange();
    const elsewhere = await seedChange(t.otherProjectId);
    const ids = (rows: Array<{ scopeChange: { id: string } }>) =>
      rows.map((row) => row.scopeChange.id);
    const pending = await inTenant<Array<{ scopeChange: { id: string } }>>((tx) =>
      scopeChangesRepo.listScopeChanges(tx, {
        status: "pending",
        projectIds: [t.projectId],
        limit: 200,
      }),
    );
    expect(ids(pending)).toContain(mine.change.id);
    expect(ids(pending)).not.toContain(elsewhere.change.id);
    const all = await inTenant<Array<{ scopeChange: { id: string } }>>((tx) =>
      scopeChangesRepo.listScopeChanges(tx, { projectIds: null, limit: 200 }),
    );
    expect(ids(all)).toEqual(expect.arrayContaining([mine.change.id, elsewhere.change.id]));
    expect(
      await inTenant((tx) => scopeChangesRepo.listScopeChanges(tx, { projectIds: [], limit: 200 })),
    ).toEqual([]);
  });
});

describe("specsRepo × feedback", () => {
  it("a versão guarda o feedback de que nasceu", async () => {
    const issue = await seedIssue(client, t);
    const feedback = await seedFeedback(client, t, issue.id, {
      outcome: "accepted",
      conflicts: [],
    });
    const saved = await inTenant<{ version: { createdFromFeedbackId: string | null } } | null>(
      (tx) =>
        specsRepo.insertSpecVersion(tx, {
          specId: randomUUID(),
          versionId: randomUUID(),
          tenantId: t.tenantId,
          issueId: issue.id,
          baseVersion: 0,
          repositoryId: randomUUID(),
          contentMd: "# Spec",
          planJson: {},
          contentSha256: "c".repeat(64),
          acceptanceCriteria: [{ code: "AC-1", text: "x" }],
          sources: { ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc" },
          createdBy: t.userId,
          createdFromFeedbackId: feedback.id,
          addedTasks: [],
          invalidatedCodes: [],
        }),
    );
    expect(saved?.version.createdFromFeedbackId).toBe(feedback.id);
  });
});
