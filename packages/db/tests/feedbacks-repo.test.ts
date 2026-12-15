// Repositório de feedbacks (feature 012), contra Postgres real.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { feedbacksRepo, type DbClient } from "../src/index.js";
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

describe("feedbacksRepo", () => {
  it("grava e lê o feedback, com os padrões", async () => {
    const issue = await seedIssue(client, t);
    const row = await seedFeedback(client, t, issue.id, {
      outcome: "accepted",
      conflicts: [],
      warningJustification: "streaming",
    });
    expect(row).toMatchObject({
      outcome: "accepted",
      conflicts: [],
      scopeVerdict: null,
      warningJustification: "streaming",
      resultingSpecVersion: null,
      externalCommentId: null,
    });
    const found = await inTenant((tx) => feedbacksRepo.findFeedback(tx, row.id));
    expect(found).toMatchObject({ id: row.id, issueId: issue.id });
    expect(await inTenant((tx) => feedbacksRepo.findFeedback(tx, randomUUID()))).toBeNull();
    expect(
      await inTenant((tx) => feedbacksRepo.findFeedback(tx, row.id, { lock: "update" })),
    ).toMatchObject({ id: row.id });
  });

  it("lista da tarefa do mais novo para o mais antigo, e só os dela", async () => {
    const issue = await seedIssue(client, t);
    const other = await seedIssue(client, t);
    const first = await seedFeedback(client, t, issue.id, { body: "primeiro" });
    const second = await seedFeedback(client, t, issue.id, { body: "segundo" });
    await seedFeedback(client, t, other.id);
    const listed = await inTenant<Array<{ id: string }>>((tx) =>
      feedbacksRepo.listFeedbackByIssue(tx, issue.id),
    );
    expect(listed.map((row) => row.id)).toEqual([second.id, first.id]);
  });

  it("último recusado do autor na tarefa", async () => {
    const issue = await seedIssue(client, t);
    const rejected = await seedFeedback(client, t, issue.id);
    await seedFeedback(client, t, issue.id, { outcome: "accepted", conflicts: [] });
    await seedFeedback(client, t, issue.id, { authorUserId: t.leadId });
    const last = await inTenant((tx) =>
      feedbacksRepo.findLastRejectedByAuthor(tx, issue.id, t.userId),
    );
    expect(last).toMatchObject({ id: rejected.id });
    expect(
      await inTenant((tx) => feedbacksRepo.findLastRejectedByAuthor(tx, issue.id, randomUUID())),
    ).toBeNull();
  });

  it("marca overridden só o recusado por conflito", async () => {
    const issue = await seedIssue(client, t);
    const rejected = await seedFeedback(client, t, issue.id);
    const accepted = await seedFeedback(client, t, issue.id, {
      outcome: "accepted",
      conflicts: [],
    });
    expect(await inTenant((tx) => feedbacksRepo.markOverridden(tx, rejected.id))).toMatchObject({
      outcome: "overridden",
    });
    expect(await inTenant((tx) => feedbacksRepo.markOverridden(tx, rejected.id))).toBeNull();
    expect(await inTenant((tx) => feedbacksRepo.markOverridden(tx, accepted.id))).toBeNull();
  });

  it("a versão resultante é gravada uma vez", async () => {
    const issue = await seedIssue(client, t);
    const row = await seedFeedback(client, t, issue.id, { outcome: "accepted", conflicts: [] });
    expect(await inTenant((tx) => feedbacksRepo.setResultingSpecVersion(tx, row.id, 2))).toBe(true);
    expect(await inTenant((tx) => feedbacksRepo.setResultingSpecVersion(tx, row.id, 3))).toBe(
      false,
    );
    expect(await inTenant((tx) => feedbacksRepo.findFeedback(tx, row.id))).toMatchObject({
      resultingSpecVersion: 2,
    });
  });

  it("o id do comentário publicado", async () => {
    const issue = await seedIssue(client, t);
    const row = await seedFeedback(client, t, issue.id, { outcome: "accepted", conflicts: [] });
    await inTenant((tx) => feedbacksRepo.setExternalCommentId(tx, row.id, "10001"));
    expect(await inTenant((tx) => feedbacksRepo.findFeedback(tx, row.id))).toMatchObject({
      externalCommentId: "10001",
    });
  });

  it("sem versão: os que podem estar liberados, do mais antigo para o mais novo", async () => {
    const issue = await seedIssue(client, t);
    const accepted = await seedFeedback(client, t, issue.id, {
      outcome: "accepted",
      conflicts: [],
    });
    await seedFeedback(client, t, issue.id);
    const scope = await seedFeedback(client, t, issue.id, {
      outcome: "scope_change",
      conflicts: [],
    });
    const applied = await seedFeedback(client, t, issue.id, { outcome: "accepted", conflicts: [] });
    await inTenant((tx) => feedbacksRepo.setResultingSpecVersion(tx, applied.id, 2));
    const listed = await inTenant<Array<{ id: string }>>((tx) =>
      feedbacksRepo.listUnappliedByIssue(tx, issue.id),
    );
    expect(listed.map((row) => row.id)).toEqual([accepted.id, scope.id]);
  });

  it("título e versão das regras e dos documentos citados", async () => {
    const targets = await inTenant<Awaited<ReturnType<typeof feedbacksRepo.findConflictTargets>>>(
      (tx) =>
        feedbacksRepo.findConflictTargets(tx, {
          ruleVersionIds: [t.ruleVersionId, randomUUID()],
          documentVersionIds: [t.documentVersionId],
        }),
    );
    expect(targets.rules.get(t.ruleVersionId)).toEqual({
      title: "Nunca registrar dados pessoais em logs",
      version: 3,
    });
    expect(targets.rules.size).toBe(1);
    expect(targets.documents.get(t.documentVersionId)).toEqual({
      documentId: t.documentId,
      title: "politica-lgpd.pdf",
      version: 2,
    });
    const empty = await inTenant<typeof targets>((tx) =>
      feedbacksRepo.findConflictTargets(tx, { ruleVersionIds: [], documentVersionIds: [] }),
    );
    expect(empty.rules.size + empty.documents.size).toBe(0);
  });
});
