// Feature 014: eventos de PR no webhook do GitHub, PR no detalhe e no status da tarefa, e o delta do revisor.
// O worker é simulado: `reviewerRequestedChanges` grava o que ele gravaria (os testes dele estão em apps/worker).
import { createHmac, randomUUID } from "node:crypto";
import {
  FEEDBACK_MESSAGES,
  PR_MESSAGES,
  type IssueDetail,
  type IssueStatus,
} from "@issue-pilot/contracts";
import { issuesRepo, pullRequestsRepo, webhookDeliveriesRepo } from "@issue-pilot/db";
import { decideTransition } from "@issue-pilot/domain";
import { FAKE_GITHUB_REPOSITORIES, FAKE_WEBHOOK_SECRETS } from "@issue-pilot/integrations";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { issueEvents } from "./feedback-helpers.js";
import { cliTokenOf, markTask, openGates, recordAll, startImplementing } from "./gates-helpers.js";
import { call, createTestApp, findIssue, type TestApp } from "./helpers.js";
import {
  approve,
  feedbackOf,
  inCodeReview,
  inPrDraft,
  openPullRequest,
  REPO,
  REVIEWER,
  reviewerRequestedAndDevResumed,
  reviewerRequestedChanges,
} from "./pull-requests-helpers.js";
import {
  contentMd,
  healthyTenant,
  ok,
  resetQueue,
  save,
  task,
  versionBody,
  type SpecFixture,
} from "./spec-helpers.js";

let t: TestApp;
let f: SpecFixture;
let installationId: string;
beforeAll(async () => {
  t = await createTestApp();
  f = await healthyTenant(t);
  installationId = [...t.integrations.state.installations.keys()].at(-1)!;
});
afterAll(() => t.close());
beforeEach(() => {
  resetQueue(t);
  t.workflowQueue.webhookJobs.length = 0;
  t.workflowQueue.failWebhooks = false;
});

const repositoryPayload = {
  id: Number(FAKE_GITHUB_REPOSITORIES.find((repo) => repo.fullName === REPO)!.id),
  full_name: REPO,
  default_branch: "main",
};

async function deliver(event: string, payload: Record<string, unknown>, deliveryId = randomUUID()) {
  const body = JSON.stringify({ installation: { id: Number(installationId) }, ...payload });
  const signature = createHmac("sha256", FAKE_WEBHOOK_SECRETS.github).update(body).digest("hex");
  const response = await fetch(`${t.baseUrl}/webhooks/github`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": `sha256=${signature}`,
      "x-github-event": event,
      "x-github-delivery": deliveryId,
    },
    body,
  });
  return { status: response.status, deliveryId };
}

const delivery = (deliveryId: string) =>
  t.db.withTenant(f.tenant.id, (tx) =>
    webhookDeliveriesRepo.findDelivery(tx, "github", deliveryId),
  );
const rowOf = (issueId: string) =>
  t.db.withTenant(f.tenant.id, (tx) => pullRequestsRepo.findByIssue(tx, issueId));

describe("POST /webhooks/github — eventos do PR de uma tarefa", () => {
  const review = (number: number, state: string) => ({
    action: "submitted",
    repository: repositoryPayload,
    pull_request: { number },
    review: {
      id: 555,
      state,
      body: "o texto da revisão fica no GitHub",
      html_url: `https://github.com/${REPO}/pull/${number}#pullrequestreview-555`,
      user: { login: REVIEWER },
    },
  });

  it("mudanças pedidas → 202: entrega recebida e job para o worker, sem o texto da revisão", async () => {
    const issue = await inCodeReview(t, f);
    const { number } = (await rowOf(issue.id))!;
    const sent = await deliver("pull_request_review", review(number, "changes_requested"));
    expect(sent.status).toBe(202);
    expect(await delivery(sent.deliveryId)).toMatchObject({
      status: "received",
      eventType: "pull_request_review",
    });
    expect(t.workflowQueue.webhookJobs).toEqual([
      {
        tenantId: f.tenant.id,
        deliveryRowId: (await delivery(sent.deliveryId))!.id,
        provider: "github",
        events: [
          {
            type: "pull_request.changes_requested",
            externalId: String(repositoryPayload.id),
            data: {
              number,
              reviewId: "555",
              reviewerLogin: REVIEWER,
              reviewUrl: `https://github.com/${REPO}/pull/${number}#pullrequestreview-555`,
            },
          },
        ],
      },
    ]);
    expect(JSON.stringify(t.workflowQueue.webhookJobs)).not.toContain("o texto da revisão");
    // A API não decide: a tarefa só se move quando o worker processa.
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("in_code_review");
  });

  it("merge, fechamento e reabertura também vão para o worker", async () => {
    const issue = await inCodeReview(t, f);
    const { number } = (await rowOf(issue.id))!;
    const closed = (merged: boolean, action = "closed") => ({
      action,
      repository: repositoryPayload,
      pull_request: { number, merged, draft: false },
    });
    for (const payload of [closed(true), closed(false), closed(false, "reopened")]) {
      expect((await deliver("pull_request", payload)).status).toBe(202);
    }
    expect(t.workflowQueue.webhookJobs.map((job) => job.events[0]!.type)).toEqual([
      "pull_request.merged",
      "pull_request.closed",
      "pull_request.reopened",
    ]);
  });

  it("entrega repetida → 200, sem outro job", async () => {
    const issue = await inCodeReview(t, f);
    const { number } = (await rowOf(issue.id))!;
    const first = await deliver("pull_request_review", review(number, "approved"));
    expect(first.status).toBe(202);
    const again = await deliver(
      "pull_request_review",
      review(number, "approved"),
      first.deliveryId,
    );
    expect(again.status).toBe(200);
    expect(t.workflowQueue.webhookJobs).toHaveLength(1);
  });

  it("PR que não é de uma tarefa, ou evento que a pipeline não trata → 200 e entrega ignored", async () => {
    await inCodeReview(t, f);
    const other = await deliver("pull_request_review", review(987_654, "changes_requested"));
    expect(other.status).toBe(200);
    expect((await delivery(other.deliveryId))!.status).toBe("ignored");
    const opened = await deliver("pull_request", {
      action: "opened",
      repository: repositoryPayload,
      pull_request: { number: 1, merged: false, draft: true },
    });
    expect(opened.status).toBe(200);
    expect((await delivery(opened.deliveryId))!.status).toBe("ignored");
    expect(t.workflowQueue.webhookJobs).toEqual([]);
  });

  it("fila fora → 202 com a entrega failed (queue); a reentrega a retoma", async () => {
    const issue = await inCodeReview(t, f);
    const { number } = (await rowOf(issue.id))!;
    t.workflowQueue.failWebhooks = true;
    const sent = await deliver("pull_request_review", review(number, "changes_requested"));
    expect(sent.status).toBe(202);
    expect(await delivery(sent.deliveryId)).toMatchObject({ status: "failed", error: "queue" });
    t.workflowQueue.failWebhooks = false;
    const again = await deliver(
      "pull_request_review",
      review(number, "changes_requested"),
      sent.deliveryId,
    );
    expect(again.status).toBe(202);
    expect((await delivery(sent.deliveryId))!.status).toBe("received");
    expect(t.workflowQueue.webhookJobs).toHaveLength(1);
  });

  it("assinatura inválida → 401, sem gravar nada", async () => {
    const response = await fetch(`${t.baseUrl}/webhooks/github`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
        "x-github-event": "pull_request",
        "x-github-delivery": randomUUID(),
      },
      body: JSON.stringify({ action: "closed" }),
    });
    expect(response.status).toBe(401);
  });
});

describe("PR no detalhe e no status da tarefa", () => {
  const status = (key: string) =>
    ok(call<IssueStatus>(t.baseUrl, "GET", `/issues/${key}/status`, { token: f.dev }));

  it("o detalhe traz o PR; antes dele, null", async () => {
    const issue = await inPrDraft(t, f);
    const detail = await ok(
      call<IssueDetail>(t.baseUrl, "GET", `/issues/${issue.externalKey}`, { token: f.dev }),
    );
    expect(detail.pullRequest).toMatchObject({
      state: "draft",
      number: (await rowOf(issue.id))!.number,
    });
  });

  it("o próximo passo cita o endereço do PR em pr_draft e em in_code_review", async () => {
    const issue = await inPrDraft(t, f);
    const { url } = (await rowOf(issue.id))!;
    const key = issue.externalKey;
    expect((await status(key)).nextStep).toBe(
      `Confira o PR ${url} e rode /issue-pilot:approve --id ${key}.`,
    );
    await ok(approve(t, f, key, "pull_request"));
    expect((await status(key)).nextStep).toBe(`Aguarde a revisão do PR ${url}.`);
  });

  it("avisa da revisão que não virou feedback e do PR fechado fora da revisão", async () => {
    const issue = await inPrDraft(t, f);
    const row = (await rowOf(issue.id))!;
    const reviewUrl = `${row.url}#pullrequestreview-9`;
    await t.db.withTenant(f.tenant.id, (tx) =>
      pullRequestsRepo.setState(tx, row.id, "closed", {
        pendingReview: { login: REVIEWER, url: reviewUrl },
      }),
    );
    expect((await status(issue.externalKey)).notices).toEqual(
      expect.arrayContaining([
        PR_MESSAGES.pendingReview(REVIEWER, reviewUrl),
        PR_MESSAGES.closedOutsideReview(row.url),
      ]),
    );
  });

  it("pedido do revisor recusado por regra: o aviso cita o revisor, a regra e a versão", async () => {
    const issue = await inCodeReview(t, f);
    await reviewerRequestedChanges(t, f, issue, {
      outcome: "rejected_conflict",
      conflicts: [
        {
          source: "rule",
          ruleVersionId: f.ruleVersionId,
          severity: "blocker",
          explanation: "O pedido registra CPF em log.",
        },
      ],
    });
    // A tarefa espera o dev em in_code_review: o aviso e o próximo passo já aparecem ali (2026-12-19).
    const waiting = await status(issue.externalKey);
    expect(waiting.state).toBe("in_code_review");
    expect(waiting.notices).toContain(PR_MESSAGES.reviewerRuleConflict(REVIEWER, f.ruleTitle, 1));
    expect(waiting.nextStep).toBe(
      PR_MESSAGES.changesRequestedNextStep((await rowOf(issue.id))!.url, issue.externalKey),
    );
    // E continuam depois de o dev voltar a implementing.
    await ok(startImplementing(t, f, issue.externalKey));
    expect((await status(issue.externalKey)).notices).toContain(
      PR_MESSAGES.reviewerRuleConflict(REVIEWER, f.ruleTitle, 1),
    );
  });

  it("pedido do revisor que muda o escopo: o aviso cita os critérios, e não há ScopeChange", async () => {
    const issue = await inCodeReview(t, f);
    const id = await reviewerRequestedChanges(t, f, issue, {
      outcome: "scope_change",
      scopeVerdict: { affectedAcceptanceCriteria: ["AC-2"], explanation: "Remove o AC-2." },
    });
    const feedback = await feedbackOf(t, f, issue.externalKey, id);
    expect(feedback).toMatchObject({
      source: "reviewer",
      reviewerLogin: REVIEWER,
      outcome: "scope_change",
      scopeChange: null,
      affectedAcceptanceCriteria: ["AC-2"],
      pendingApplication: false,
    });
    expect(feedback.reviewUrl).toContain("pullrequestreview");
    expect((await status(issue.externalKey)).notices).toContain(
      PR_MESSAGES.reviewerScopeChange(REVIEWER, ["AC-2"]),
    );
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("in_code_review");
  });
});

describe("volta a implementing pelo dev (2026-12-19)", () => {
  it("com mudanças pedidas: in_code_review → implementing pelo dev, com ciclo novo de gates", async () => {
    const issue = await inCodeReview(t, f);
    const key = issue.externalKey;
    await reviewerRequestedChanges(t, f, issue);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("in_code_review");
    const moved = await ok(startImplementing(t, f, key));
    expect(moved.state).toBe("implementing");
    const row = (await findIssue(t.db, f.tenant.id, issue.id))!;
    expect(row.gateCycle).toBe(issue.gateCycle + 1);
    const transition = (await issueEvents(t, f, "issue.transitioned", issue.id)).at(-1)!;
    expect(transition).toMatchObject({
      actorType: "user",
      fromState: "in_code_review",
      toState: "implementing",
      payload: { trigger: "api" },
    });
    expect(t.workflowQueue.syncFor(issue.id).length).toBeGreaterThan(0);
  });

  it("sem mudanças pedidas: 409 com o texto da spec, e a tarefa continua em revisão", async () => {
    const issue = await inCodeReview(t, f);
    const key = issue.externalKey;
    const res = await startImplementing(t, f, key);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: PR_MESSAGES.noChangesRequested(key),
    });
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("in_code_review");
  });

  it("PR aprovado por outro revisor com o pedido aceito ainda sem versão: o dev ainda pode voltar", async () => {
    const issue = await inCodeReview(t, f);
    await reviewerRequestedChanges(t, f, issue);
    const row = (await rowOf(issue.id))!;
    await t.db.withTenant(f.tenant.id, (tx) => pullRequestsRepo.setState(tx, row.id, "approved"));
    expect((await ok(startImplementing(t, f, issue.externalKey))).state).toBe("implementing");
  });

  it("o delta não é salvo em in_code_review: primeiro o dev volta a implementing", async () => {
    const issue = await inCodeReview(t, f);
    const id = await reviewerRequestedChanges(t, f, issue);
    const res = await save(
      t,
      f,
      issue.externalKey,
      versionBody(f, {
        baseVersion: 1,
        contentMd: contentMd("Delta do revisor."),
        planTasks: [task("T-3", ["AC-1"], "Trocar o cron por fila")],
        feedbackId: id,
      }),
    );
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("INVALID_TRANSITION");
  });
});

describe("delta do pedido do revisor (P1)", () => {
  const delta = (over: Record<string, unknown> = {}) =>
    versionBody(f, {
      baseVersion: 1,
      contentMd: contentMd("Delta do revisor."),
      planTasks: [task("T-3", ["AC-1"], "Trocar o cron por fila")],
      ...over,
    });

  it("aceito: fica pendente de aplicação já em in_code_review, e o contexto o entrega ao spec-writer", async () => {
    const issue = await inCodeReview(t, f);
    const id = await reviewerRequestedChanges(t, f, issue);
    const feedback = await feedbackOf(t, f, issue.externalKey, id);
    expect(feedback).toMatchObject({ outcome: "accepted", pendingApplication: true, author: null });
    const context = await ok(
      call<{ pendingFeedback: Array<Record<string, unknown>> }>(
        t.baseUrl,
        "GET",
        `/issues/${issue.externalKey}/context?repositoryId=${f.repositoryId}`,
        { token: f.dev },
      ),
    );
    expect(context.pendingFeedback).toEqual([
      expect.objectContaining({
        id,
        checkpoint: "pull_request",
        source: "reviewer",
        reviewerLogin: REVIEWER,
        origin: "accepted",
      }),
    ]);
    const status = await ok(
      call<IssueStatus>(t.baseUrl, "GET", `/issues/${issue.externalKey}/status`, { token: f.dev }),
    );
    expect(status.notices).toContain(PR_MESSAGES.reviewerDeltaPending(REVIEWER, issue.externalKey));
  });

  it("os gates não abrem enquanto o delta não é salvo → 409 com o texto de P1", async () => {
    const issue = await inCodeReview(t, f);
    await reviewerRequestedAndDevResumed(t, f, issue);
    const res = await openGates(t, f, issue.externalKey);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: PR_MESSAGES.reviewerDeltaPending(REVIEWER, issue.externalKey),
    });
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("implementing");
  });

  it("o save_spec com o feedbackId grava a versão sem transição; depois os gates abrem", async () => {
    const issue = await inCodeReview(t, f);
    const key = issue.externalKey;
    const id = await reviewerRequestedAndDevResumed(t, f, issue);
    const syncBefore = t.workflowQueue.syncFor(issue.id).length;
    const transitionsBefore = (await issueEvents(t, f, "issue.transitioned", issue.id)).length;
    const spec = await ok(save(t, f, key, delta({ feedbackId: id })), 201);
    expect(spec.currentVersion).toBe(2);
    expect(spec.current.createdFromFeedbackId).toBe(id);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("implementing");
    expect(await issueEvents(t, f, "issue.transitioned", issue.id)).toHaveLength(transitionsBefore);
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(syncBefore);
    const created = await issueEvents(t, f, "spec.version_created", issue.id);
    expect(created.at(-1)!.payload).toMatchObject({ feedbackId: id, baseVersion: 1 });
    expect(await feedbackOf(t, f, key, id)).toMatchObject({
      resultingSpecVersion: 2,
      pendingApplication: false,
    });
    // A tarefa nova do delta precisa ser executada antes dos gates, como qualquer outra (013).
    expect((await openGates(t, f, key)).status).toBe(409);
    await ok(markTask(t, f, key, "T-3", { status: "done", commitSha: "c".repeat(40) }));
    await ok(openGates(t, f, key));
    const moved = await recordAll(t, f, key, {}, { specVersion: 2, commitSha: "c".repeat(40) });
    expect(moved.state).toBe("impl_review");
  });

  it("recusas do save_spec: sem feedbackId em implementing, feedback recusado, e fora de implementing", async () => {
    const issue = await inCodeReview(t, f);
    const key = issue.externalKey;
    const rejected = await reviewerRequestedAndDevResumed(t, f, issue, {
      outcome: "rejected_conflict",
    });
    const plain = await save(t, f, key, delta());
    expect(plain.status).toBe(409);
    expect(plain.body.code).toBe("INVALID_TRANSITION");
    const notReleased = await save(t, f, key, delta({ feedbackId: rejected }));
    expect(notReleased.status).toBe(409);
    expect(notReleased.body.code).toBe("CONFLICT");

    const review = await inCodeReview(t, f);
    const accepted = await reviewerRequestedChanges(t, f, review);
    // O PR foi mergeado antes de o delta ser salvo (o worker leva a tarefa a `done`): o feedback perdeu a vez.
    await t.db.withTenant(f.tenant.id, async (tx) => {
      const current = (await issuesRepo.findById(tx, review.id, { lock: "update" }))!;
      const decision = decideTransition({
        from: current.state,
        to: "done",
        actor: { type: "webhook" },
      });
      if (!decision.ok) throw new Error("transição recusada");
      await issuesRepo.applyTransition(tx, {
        issue: current,
        to: "done",
        effects: decision.effects,
        actor: { actorType: "webhook", actorId: "github" },
        payload: { trigger: "pull_request", reason: "merged_outside_review" },
      });
    });
    const outside = await save(t, f, review.externalKey, delta({ feedbackId: accepted }));
    expect(outside.status).toBe(409);
    expect(outside.body.code).toBe("CONFLICT");
  });

  it("o pedido do revisor não aceita override", async () => {
    const issue = await inCodeReview(t, f);
    const id = await reviewerRequestedChanges(t, f, issue, {
      outcome: "rejected_conflict",
      conflicts: [
        { source: "rule", ruleVersionId: f.ruleVersionId, severity: "blocker", explanation: "x" },
      ],
    });
    const res = await call(t.baseUrl, "POST", `/feedback/${id}/overrides`, {
      token: await cliTokenOf(t, f),
      body: { justification: "exigência do cliente, aprovada" },
    });
    expect(res.status).toBe(409);
    expect((res.body as { message?: string }).message).toBe(FEEDBACK_MESSAGES.notOverridable);
  });

  it("depois do delta, a aprovação do checkpoint 2 e a abertura reaproveitam o PR", async () => {
    const issue = await inCodeReview(t, f);
    const key = issue.externalKey;
    const before = (await rowOf(issue.id))!;
    const id = await reviewerRequestedAndDevResumed(t, f, issue);
    await ok(save(t, f, key, delta({ feedbackId: id })), 201);
    const commit = "d".repeat(40);
    await ok(markTask(t, f, key, "T-3", { status: "done", commitSha: commit }));
    await ok(openGates(t, f, key));
    await recordAll(t, f, key, {}, { specVersion: 2, commitSha: commit });
    await ok(approve(t, f, key, "implementation", { specVersion: 2 }));
    t.integrations.state.branchHeads.set(`${REPO}@${before.headBranch}`, commit);
    const reused = await ok(openPullRequest(t, f, key), 200);
    expect(reused).toMatchObject({ id: before.id, number: before.number, state: "draft" });
  });
});
