// Feature 009: o job `issue.comment` publica o comentário no Jira, com as mesmas tentativas da sincronização.
import { appendEvent, createDbClient, feedbacksRepo, type DbClient } from "@issue-pilot/db";
import { createIntegrationProviders, type IntegrationProviders } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processIssueComment } from "../src/workflow/issue-comment.js";
import {
  eventsOf,
  seedWorkflowIssue,
  seedWorkflowTenant,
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

const job = (tenantId: string, issueId: string, body = "Olá") => ({
  tenantId,
  issueId,
  commentId: uuidv7(),
  body,
});

describe("issue.comment", () => {
  it("publica no Jira e grava issue.comment_posted sem o texto", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_review");
    const data = job(t.tenantId, issue.id, "Plano aprovado.\nSeguimos para a implementação.");
    expect(await processIssueComment({ ...ctx }, data, { lastAttempt: false })).toBe("posted");
    const posted = providers.fake!.state.comments.filter(
      (c) => c.siteId === t.siteId && c.key === issue.externalKey,
    );
    expect(posted.map((c) => c.body)).toEqual([data.body]);
    const [event] = await eventsOf(ctx, t, "issue.comment_posted", issue.id);
    expect(event).toMatchObject({
      actorType: "system",
      actorId: "worker:issue.comment",
      payload: { commentId: data.commentId, externalCommentId: posted[0]!.id },
    });
    expect(JSON.stringify(event!.payload)).not.toContain("Plano aprovado");
  });

  it("Jira fora: relança; na última tentativa grava issue.comment_failed e termina", async () => {
    const t = await seedWorkflowTenant(ctx, "unavailable");
    const issue = await seedWorkflowIssue(ctx, t, "spec_review");
    const data = job(t.tenantId, issue.id);
    await expect(
      processIssueComment({ ...ctx }, data, { lastAttempt: false }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(await eventsOf(ctx, t, "issue.comment_failed", issue.id)).toEqual([]);
    expect(await processIssueComment({ ...ctx }, data, { lastAttempt: true })).toBe("failed");
    const [event] = await eventsOf(ctx, t, "issue.comment_failed", issue.id);
    expect(event!.payload).toEqual({ commentId: data.commentId, error: "unavailable" });
  });

  it("credencial revogada, Jira desconectado ou tarefa desconhecida: termina na hora", async () => {
    const revoked = await seedWorkflowTenant(ctx, "revoked");
    const a = await seedWorkflowIssue(ctx, revoked, "ready");
    expect(
      await processIssueComment({ ...ctx }, job(revoked.tenantId, a.id), { lastAttempt: false }),
    ).toBe("failed");
    const none = await seedWorkflowTenant(ctx, null);
    const b = await seedWorkflowIssue(ctx, none, "ready", { tracker: null });
    expect(
      await processIssueComment({ ...ctx }, job(none.tenantId, b.id), { lastAttempt: false }),
    ).toBe("failed");
    expect((await eventsOf(ctx, none, "issue.comment_failed", b.id))[0]!.payload).toMatchObject({
      error: "disconnected",
    });
    expect(
      await processIssueComment({ ...ctx }, job(none.tenantId, uuidv7()), { lastAttempt: false }),
    ).toBe("skipped");
  });

  it("comentário de um feedback: grava o id do comentário publicado no feedback (feature 012)", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_review");
    const feedbackId = uuidv7();
    await db.withTenant(t.tenantId, (tx) =>
      feedbacksRepo.insertFeedback(tx, {
        id: feedbackId,
        tenantId: t.tenantId,
        issueId: issue.id,
        repositoryId: uuidv7(),
        checkpoint: "plan",
        source: "developer",
        authorUserId: t.userId,
        body: "usar fila em vez de cron",
        outcome: "accepted",
      }),
    );
    const data = {
      ...job(t.tenantId, issue.id, "Feedback de Ana (checkpoint 1): usar fila"),
      feedbackId,
    };
    expect(await processIssueComment({ ...ctx }, data, { lastAttempt: false })).toBe("posted");
    const [posted] = providers.fake!.state.comments.filter(
      (c) => c.siteId === t.siteId && c.key === issue.externalKey,
    );
    const feedback = await db.withTenant(t.tenantId, (tx) =>
      feedbacksRepo.findFeedback(tx, feedbackId),
    );
    expect(feedback?.externalCommentId).toBe(posted!.id);
    // `feedbackId` fora do formato é ignorado: o comentário sai do mesmo jeito.
    const odd = { ...job(t.tenantId, issue.id), feedbackId: "não é uuid" };
    expect(await processIssueComment({ ...ctx }, odd, { lastAttempt: false })).toBe("posted");
  });

  it("job que espera o pedido (feature 012): sem o issue.comment_requested, tenta de novo e não publica", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "spec_review");
    const data = { ...job(t.tenantId, issue.id, "Override aprovado"), awaitsRequestEvent: true };
    const posted = () =>
      providers.fake!.state.comments.filter(
        (c) => c.siteId === t.siteId && c.key === issue.externalKey,
      );
    // A transação da API pode ainda estar aberta: o job é relançado para a próxima tentativa.
    await expect(
      processIssueComment({ ...ctx }, data, { lastAttempt: false }),
    ).rejects.toMatchObject({ name: "CommentRequestNotCommittedError" });
    // Na última tentativa o pedido nunca foi confirmado (a API caiu antes do commit): nada é publicado.
    expect(await processIssueComment({ ...ctx }, data, { lastAttempt: true })).toBe("skipped");
    expect(posted()).toEqual([]);
    expect(await eventsOf(ctx, t, "issue.comment_failed", issue.id)).toEqual([]);

    // O pedido de outro comentário da mesma tarefa não vale para este.
    const record = (commentId: string) =>
      db.withTenant(t.tenantId, (tx) =>
        appendEvent(tx, {
          tenantId: t.tenantId,
          eventType: "issue.comment_requested",
          actorType: "user",
          actorId: t.userId,
          projectId: issue.projectId,
          issueId: issue.id,
          payload: { commentId, length: data.body.length, reason: "override" },
        }),
      );
    await record(uuidv7());
    await expect(
      processIssueComment({ ...ctx }, data, { lastAttempt: false }),
    ).rejects.toMatchObject({ name: "CommentRequestNotCommittedError" });
    // Com o pedido gravado, o comentário sai.
    await record(data.commentId);
    expect(await processIssueComment({ ...ctx }, data, { lastAttempt: false })).toBe("posted");
    expect(posted().map((c) => c.body)).toEqual([data.body]);
  });
});
