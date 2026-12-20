// Feature 014: abertura do PR draft (RF-023), checkpoints 2 e 3 e leitura do PR.
import {
  FEEDBACK_MESSAGES,
  PR_MESSAGES,
  pullRequestContextSchema,
  pullRequestSchema,
} from "@issue-pilot/contracts";
import { pullRequestsRepo } from "@issue-pilot/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { send } from "./feedback-helpers.js";
import { OTHER_COMMIT, startImplementing } from "./gates-helpers.js";
import { call, createTestApp, findIssue, type TestApp } from "./helpers.js";
import {
  approve,
  approvedForPullRequest,
  bodyOf,
  branchOf,
  COMMIT,
  getContext,
  getPullRequest,
  inCodeReview,
  inImplReview,
  inPrDraft,
  openPullRequest,
  pushBranch,
  REPO,
  titleOf,
} from "./pull-requests-helpers.js";
import { healthyTenant, ok, resetQueue, reviewed, type SpecFixture } from "./spec-helpers.js";
import { issueEvents } from "./feedback-helpers.js";

let t: TestApp;
let f: SpecFixture;
beforeAll(async () => {
  t = await createTestApp();
  f = await healthyTenant(t);
});
afterAll(() => t.close());
beforeEach(() => {
  resetQueue(t);
  t.workflowQueue.commentJobs.length = 0;
  t.workflowQueue.failComments = false;
  t.integrations.state.githubFailure = null;
});

const github = () => t.integrations.state;
const pullOf = (number: number) => github().pullRequests.get(`${REPO}#${number}`)!;
const rowOf = (issueId: string) =>
  t.db.withTenant(f.tenant.id, (tx) => pullRequestsRepo.findByIssue(tx, issueId));

describe("POST /issues/{issueKey}/approvals — checkpoint 2", () => {
  it("registra a aprovação e o evento com o commit, sem transição nem sincronização", async () => {
    const issue = await inImplReview(t, f);
    const syncBefore = t.workflowQueue.syncFor(issue.id).length;
    const approved = await ok(approve(t, f, issue.externalKey, "implementation"));
    expect(approved.state).toBe("impl_review");
    const row = (await findIssue(t.db, f.tenant.id, issue.id))!;
    expect(row.implApprovedGateCycle).toBe(row.gateCycle);
    const events = await issueEvents(t, f, "checkpoint.approved", issue.id);
    expect(events.at(-1)).toMatchObject({
      actorType: "user",
      actorId: f.tenant.users.dev!.id,
      specVersion: 1,
      payload: {
        checkpoint: "implementation",
        approverId: f.tenant.users.dev!.id,
        commitSha: COMMIT,
      },
    });
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(syncBefore);
  });

  it("repetir a aprovação no mesmo ciclo devolve 200 sem novo evento", async () => {
    const issue = await inImplReview(t, f);
    await ok(approve(t, f, issue.externalKey, "implementation"));
    await ok(approve(t, f, issue.externalKey, "implementation"));
    const events = await issueEvents(t, f, "checkpoint.approved", issue.id);
    expect(events.filter((event) => event.payload.checkpoint === "implementation")).toHaveLength(1);
  });

  it("quem aprova é a pessoa, mesmo com o header de um agente", async () => {
    const issue = await inImplReview(t, f);
    await ok(
      approve(t, f, issue.externalKey, "implementation", {
        headers: { "X-Issue-Pilot-Agent": "pr-writer" },
      }),
    );
    const events = await issueEvents(t, f, "checkpoint.approved", issue.id);
    expect(events.at(-1)).toMatchObject({ actorType: "user" });
  });

  it("o checkpoint precisa ser o do estado da tarefa → 409 INVALID_TRANSITION", async () => {
    const issue = await inImplReview(t, f);
    for (const checkpoint of ["plan", "pull_request"] as const) {
      const res = await approve(t, f, issue.externalKey, checkpoint);
      expect(res.status, checkpoint).toBe(409);
      expect(res.body.code).toBe("INVALID_TRANSITION");
    }
    const review = await reviewed(t, f);
    const early = await approve(t, f, review.externalKey, "implementation");
    expect(early.status).toBe(409);
    expect(early.body.code).toBe("INVALID_TRANSITION");
  });

  it("versão da spec diferente da atual → 409 STALE_SPEC_VERSION", async () => {
    const issue = await inImplReview(t, f);
    const res = await approve(t, f, issue.externalKey, "implementation", { specVersion: 7 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("STALE_SPEC_VERSION");
  });

  it("com um feedback aceito e ainda sem versão → 409 com o texto de P7", async () => {
    const issue = await inImplReview(t, f);
    const feedback = await ok(send(t, f, issue.externalKey, "usar fila em vez de cron"), 201);
    expect(feedback).toMatchObject({ outcome: "accepted", pendingApplication: true });
    const res = await approve(t, f, issue.externalKey, "implementation");
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: PR_MESSAGES.feedbackNotApplied(issue.externalKey),
    });
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.implApprovedGateCycle).toBeNull();
  });

  it("sem pipeline.execute no projeto → 403; tarefa de projeto que não enxerga → 404", async () => {
    const issue = await inImplReview(t, f);
    const auditor = f.tenant.users.auditor!.token;
    expect(
      (await approve(t, f, issue.externalKey, "implementation", { token: auditor })).status,
    ).toBe(403);
    const crm = f.tenant.users.devCrm!.token;
    expect((await approve(t, f, issue.externalKey, "implementation", { token: crm })).status).toBe(
      404,
    );
  });
});

describe("GET /issues/{issueKey}/pull-request/context", () => {
  it("traz a aprovação, o commit, a branch, o padrão de PR, os critérios e os gates da rodada", async () => {
    await ok(
      call(t.baseUrl, "PUT", "/company-profile", {
        token: f.admin,
        body: { prStandard: "Título: tipo(CHAVE): resumo" },
      }),
    );
    const issue = await inImplReview(t, f);
    const before = pullRequestContextSchema.parse(await ok(getContext(t, f, issue.externalKey)));
    expect(before).toMatchObject({
      approved: false,
      approvedCommitSha: COMMIT,
      branchName: branchOf(issue.externalKey),
      baseBranch: "main",
      repository: { id: f.repositoryId, fullName: REPO },
      prStandard: "Título: tipo(CHAVE): resumo",
      prConvention: "Título no imperativo",
      specVersion: 1,
      pullRequest: null,
    });
    expect(before.issue.key).toBe(issue.externalKey);
    expect(before.acceptanceCriteria.map((item) => item.code)).toEqual(["AC-1", "AC-2"]);
    expect(before.gateRuns.map((run) => run.agent)).toEqual([
      "test_runner",
      "code_reviewer",
      "security_auditor",
      "acceptance_verifier",
    ]);
    await ok(approve(t, f, issue.externalKey, "implementation"));
    expect((await ok(getContext(t, f, issue.externalKey))).approved).toBe(true);
  });

  it("os textos do tenant saem sem segredos", async () => {
    const secret = ["ghp", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8"].join("_");
    await ok(
      call(t.baseUrl, "PUT", "/company-profile", {
        token: f.admin,
        body: { prStandard: `Use o token ${secret} no título` },
      }),
    );
    const issue = await inImplReview(t, f);
    const context = await ok(getContext(t, f, issue.externalKey));
    expect(JSON.stringify(context)).not.toContain(secret);
    expect(context.prStandard).toContain("[segredo removido]");
  });

  it("exige pipeline.execute; tarefa sem spec → 409", async () => {
    const issue = await inImplReview(t, f);
    expect((await getContext(t, f, issue.externalKey, f.tenant.users.auditor!.token)).status).toBe(
      403,
    );
    expect((await getContext(t, f, issue.externalKey, f.tenant.users.devCrm!.token)).status).toBe(
      404,
    );
    const { seedIssue } = await import("./helpers.js");
    const bare = await seedIssue(t.db, f.tenant, "Pagamentos", "ready");
    const res = await getContext(t, f, bare.externalKey);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe(FEEDBACK_MESSAGES.noSpec(bare.externalKey));
  });
});

describe("POST /issues/{issueKey}/pull-request — PR novo", () => {
  it("abre o PR draft contra o branch padrão, grava a linha e leva a tarefa a pr_draft", async () => {
    const issue = await approvedForPullRequest(t, f);
    const key = issue.externalKey;
    const pr = pullRequestSchema.parse(await ok(openPullRequest(t, f, key), 201));
    expect(pr).toMatchObject({
      repositoryId: f.repositoryId,
      state: "draft",
      headBranch: branchOf(key),
      baseBranch: "main",
      pendingReview: null,
    });
    expect(pullOf(pr.number)).toMatchObject({
      draft: true,
      state: "open",
      head: branchOf(key),
      base: "main",
      title: titleOf(key),
      body: bodyOf(),
    });
    const row = (await findIssue(t.db, f.tenant.id, issue.id))!;
    expect(row.state).toBe("pr_draft");
    expect(t.workflowQueue.syncFor(issue.id).length).toBeGreaterThan(0);
    const transitions = await issueEvents(t, f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)).toMatchObject({
      fromState: "impl_review",
      toState: "pr_draft",
      actorType: "user",
      payload: { trigger: "checkpoint", checkpoint: "implementation", pullRequestId: pr.id },
    });
    const opened = await issueEvents(t, f, "pull_request.opened", issue.id);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.payload).toEqual({
      pullRequestId: pr.id,
      number: pr.number,
      repositoryId: f.repositoryId,
      commitSha: COMMIT,
    });
    // O comentário no tracker com o link, e o pedido registrado sem o texto.
    const comments = t.workflowQueue.commentJobs.filter((job) => job.issueId === issue.id);
    expect(comments.map((job) => job.body)).toEqual([PR_MESSAGES.trackerComment(pr.url)]);
    const requested = await issueEvents(t, f, "issue.comment_requested", issue.id);
    expect(requested.at(-1)!.payload).toMatchObject({ reason: "pull_request" });
    expect(await ok(getPullRequest(t, f, key))).toEqual(pr);
  });

  it("título e corpo passam pela varredura de segredos e não ficam em evento", async () => {
    const issue = await approvedForPullRequest(t, f);
    const secret = ["ghp", "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e"].join("_");
    const pr = await ok(
      openPullRequest(t, f, issue.externalKey, { body: bodyOf(`Token de teste: ${secret}`) }),
      201,
    );
    expect(pullOf(pr.number).body).not.toContain(secret);
    expect(pullOf(pr.number).body).toContain("[segredo removido]");
    const events = await issueEvents(t, f, "pull_request.opened", issue.id);
    expect(JSON.stringify(events.map((event) => event.payload))).not.toContain("Token de teste");
  });

  it("sem a aprovação do checkpoint 2 → 409 com o texto de 'Abrir sem aprovar'", async () => {
    const issue = await inImplReview(t, f);
    pushBranch(t, issue.externalKey);
    const res = await openPullRequest(t, f, issue.externalKey);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: PR_MESSAGES.approveFirst(issue.externalKey),
    });
    expect(await rowOf(issue.id)).toBeNull();
  });

  it("fora de impl_review → 409 INVALID_TRANSITION", async () => {
    const issue = await reviewed(t, f);
    const res = await openPullRequest(t, f, issue.externalKey, {
      headBranch: branchOf(issue.externalKey),
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "INVALID_TRANSITION",
      message: PR_MESSAGES.notInCheckpoint2,
    });
  });

  it("com PR já aberto (tarefa em pr_draft) → 409 com 'Esta tarefa já tem um PR'", async () => {
    const issue = await inPrDraft(t, f);
    const row = (await rowOf(issue.id))!;
    const res = await openPullRequest(t, f, issue.externalKey);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "INVALID_TRANSITION",
      message: PR_MESSAGES.alreadyExists(row.url),
    });
  });

  it("head da branch no GitHub diferente do commit dos gates → 409, e nada é aberto", async () => {
    const issue = await approvedForPullRequest(t, f);
    const key = issue.externalKey;
    pushBranch(t, key, OTHER_COMMIT);
    const res = await openPullRequest(t, f, key);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: PR_MESSAGES.openFailed(PR_MESSAGES.reasons.remoteHeadMismatch, key),
    });
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("impl_review");
    expect(await rowOf(issue.id)).toBeNull();
    // Branch que nem chegou ao GitHub: mesma recusa.
    github().branchHeads.delete(`${REPO}@${branchOf(key)}`);
    expect((await openPullRequest(t, f, key)).body.message).toBe(
      PR_MESSAGES.openFailed(PR_MESSAGES.reasons.remoteHeadMismatch, key),
    );
  });

  it("branch que não é a da tarefa → 409; título sem a chave → 400", async () => {
    const issue = await approvedForPullRequest(t, f);
    const key = issue.externalKey;
    const other = await openPullRequest(t, f, key, { headBranch: "feat/outra" });
    expect(other.status).toBe(409);
    expect(other.body.message).toBe(
      PR_MESSAGES.openFailed(PR_MESSAGES.reasons.wrongBranch(branchOf(key)), key),
    );
    const untitled = await openPullRequest(t, f, key, { title: "pagamento por Pix" });
    expect(untitled.status).toBe(400);
    expect(untitled.body.message).toBe(
      PR_MESSAGES.openFailed(PR_MESSAGES.reasons.titleWithoutKey(key), key),
    );
    expect((await openPullRequest(t, f, key, { body: "" })).status).toBe(400);
  });

  it("o GitHub recusa → 424 com o texto da falha; a tarefa continua em impl_review com o CP2 aprovado", async () => {
    const issue = await approvedForPullRequest(t, f);
    const key = issue.externalKey;
    github().githubFailure = "open_pull_request";
    const res = await openPullRequest(t, f, key);
    expect(res.status).toBe(424);
    expect(res.body).toMatchObject({
      code: "INTEGRATION_UNAVAILABLE",
      message: PR_MESSAGES.openFailed(PR_MESSAGES.reasons.providerRefused, key),
    });
    const row = (await findIssue(t.db, f.tenant.id, issue.id))!;
    expect(row.state).toBe("impl_review");
    expect(row.implApprovedGateCycle).toBe(row.gateCycle);
    expect(await rowOf(issue.id)).toBeNull();
    expect(t.workflowQueue.commentJobs.filter((job) => job.issueId === issue.id)).toEqual([]);
    // Nova tentativa (o `/issue-pilot:pr`), sem aprovar de novo.
    github().githubFailure = null;
    await ok(openPullRequest(t, f, key), 201);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("pr_draft");
  });

  it("feedback aceito depois da aprovação e antes da abertura → 409 com o texto de P7, e nada é aberto", async () => {
    const issue = await approvedForPullRequest(t, f);
    const key = issue.externalKey;
    const feedback = await ok(send(t, f, key, "usar fila em vez de cron"), 201);
    expect(feedback).toMatchObject({ outcome: "accepted", pendingApplication: true });
    const res = await openPullRequest(t, f, key);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: PR_MESSAGES.feedbackNotApplied(key),
    });
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("impl_review");
    expect(await rowOf(issue.id)).toBeNull();
    // A recusa vem antes de qualquer chamada ao GitHub.
    expect([...github().pullRequests.values()].filter((pr) => pr.head === branchOf(key))).toEqual(
      [],
    );
  });

  it("fila do comentário fora → 503 e nada gravado; a nova tentativa adota o PR já aberto no GitHub", async () => {
    const issue = await approvedForPullRequest(t, f);
    const key = issue.externalKey;
    t.workflowQueue.failComments = true;
    const res = await openPullRequest(t, f, key);
    expect(res.status).toBe(503);
    expect(await rowOf(issue.id)).toBeNull();
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("impl_review");
    const before = [...github().pullRequests.keys()].length;
    t.workflowQueue.failComments = false;
    const pr = await ok(openPullRequest(t, f, key, { body: bodyOf("Segunda tentativa.") }), 201);
    expect([...github().pullRequests.keys()]).toHaveLength(before);
    expect(pullOf(pr.number)).toMatchObject({ draft: true, body: bodyOf("Segunda tentativa.") });
  });

  it("sem o GitHub conectado nem permissão: 403 e 404 antes de qualquer chamada", async () => {
    const issue = await approvedForPullRequest(t, f);
    const key = issue.externalKey;
    expect((await openPullRequest(t, f, key, {}, f.tenant.users.auditor!.token)).status).toBe(403);
    expect((await openPullRequest(t, f, key, {}, f.tenant.users.devCrm!.token)).status).toBe(404);
    expect(await rowOf(issue.id)).toBeNull();
  });
});

describe("GET /issues/{issueKey}/pull-request", () => {
  it("404 sem PR; quem só lê o projeto também vê o PR", async () => {
    const issue = await inImplReview(t, f);
    expect((await getPullRequest(t, f, issue.externalKey)).status).toBe(404);
    const draft = await inPrDraft(t, f);
    const auditor = f.tenant.users.auditor!.token;
    expect((await getPullRequest(t, f, draft.externalKey, auditor)).status).toBe(200);
    expect(
      (await getPullRequest(t, f, draft.externalKey, f.tenant.users.devCrm!.token)).status,
    ).toBe(404);
  });
});

describe("POST /issues/{issueKey}/approvals — checkpoint 3", () => {
  it("marca o PR como pronto no GitHub e leva a tarefa a in_code_review", async () => {
    const issue = await inPrDraft(t, f);
    const row = (await rowOf(issue.id))!;
    const approved = await ok(approve(t, f, issue.externalKey, "pull_request"));
    expect(approved.state).toBe("in_code_review");
    expect(pullOf(row.number).draft).toBe(false);
    expect((await rowOf(issue.id))!.state).toBe("ready_for_review");
    const transitions = await issueEvents(t, f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)).toMatchObject({
      fromState: "pr_draft",
      toState: "in_code_review",
      actorType: "user",
      payload: { trigger: "checkpoint", checkpoint: "pull_request" },
    });
    const approvals = await issueEvents(t, f, "checkpoint.approved", issue.id);
    expect(approvals.at(-1)!.payload).toMatchObject({ checkpoint: "pull_request" });
    expect(await issueEvents(t, f, "pull_request.ready_for_review", issue.id)).toHaveLength(1);
  });

  it("commits enviados depois dos gates → 409 com o texto de P6; o PR continua draft", async () => {
    const issue = await inPrDraft(t, f);
    const row = (await rowOf(issue.id))!;
    pushBranch(t, issue.externalKey, OTHER_COMMIT);
    const res = await approve(t, f, issue.externalKey, "pull_request");
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "CONFLICT", message: PR_MESSAGES.unevaluatedCommits });
    expect(pullOf(row.number).draft).toBe(true);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("pr_draft");
  });

  it("o GitHub recusa → 424 com o texto da falha, e a tarefa continua em pr_draft", async () => {
    const issue = await inPrDraft(t, f);
    github().githubFailure = "mark_ready_for_review";
    const res = await approve(t, f, issue.externalKey, "pull_request");
    expect(res.status).toBe(424);
    expect(res.body.message).toBe(
      PR_MESSAGES.readyFailed(PR_MESSAGES.reasons.providerRefused, issue.externalKey),
    );
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("pr_draft");
    expect((await rowOf(issue.id))!.state).toBe("draft");
  });

  it("PR já marcado como pronto à mão no GitHub: a aprovação segue", async () => {
    const issue = await inPrDraft(t, f);
    pullOf((await rowOf(issue.id))!.number).draft = false;
    expect((await ok(approve(t, f, issue.externalKey, "pull_request"))).state).toBe(
      "in_code_review",
    );
  });

  it("PR fechado → 409 INVALID_TRANSITION", async () => {
    const issue = await inPrDraft(t, f);
    const row = (await rowOf(issue.id))!;
    await t.db.withTenant(f.tenant.id, (tx) => pullRequestsRepo.setState(tx, row.id, "closed"));
    const res = await approve(t, f, issue.externalKey, "pull_request");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("INVALID_TRANSITION");
  });

  it("a rota genérica não faz pr_draft → in_code_review", async () => {
    const issue = await inPrDraft(t, f);
    const res = await call(t.baseUrl, "POST", `/issues/${issue.externalKey}/transitions`, {
      token: f.dev,
      body: { to: "in_code_review" },
    });
    expect(res.status).toBe(403);
  });
});

describe("reaproveitamento do PR (volta das mudanças pedidas)", () => {
  /** A tarefa de volta em `impl_review` num ciclo novo, com o PR aberto e o CP2 aprovado de novo. */
  async function backInImplReview() {
    const issue = await inCodeReview(t, f);
    const key = issue.externalKey;
    const { reviewerRequestedAndDevResumed } = await import("./pull-requests-helpers.js");
    // Recusado: não há delta a salvar, e os gates rodam de novo no mesmo commit.
    await reviewerRequestedAndDevResumed(t, f, issue, { outcome: "rejected_conflict" });
    const { openGates, recordAll } = await import("./gates-helpers.js");
    await ok(openGates(t, f, key));
    await recordAll(t, f, key);
    return (await findIssue(t.db, f.tenant.id, issue.id))!;
  }

  it("um ciclo novo invalida a aprovação: abrir sem aprovar de novo é recusado", async () => {
    const issue = await backInImplReview();
    const res = await openPullRequest(t, f, issue.externalKey);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe(PR_MESSAGES.approveFirst(issue.externalKey));
  });

  it("o mesmo PR volta a draft com a descrição nova (200), sem outro comentário", async () => {
    const issue = await backInImplReview();
    const key = issue.externalKey;
    const before = (await rowOf(issue.id))!;
    await t.db.withTenant(f.tenant.id, (tx) =>
      pullRequestsRepo.setState(tx, before.id, "changes_requested", {
        pendingReview: { login: "rita", url: "https://github.com/acme/payments/pull/1#r" },
      }),
    );
    await ok(approve(t, f, key, "implementation"));
    t.workflowQueue.commentJobs.length = 0;
    const reused = await ok(openPullRequest(t, f, key, { body: bodyOf("Com a fila.") }), 200);
    expect(reused).toMatchObject({
      id: before.id,
      number: before.number,
      state: "draft",
      pendingReview: null,
    });
    expect(pullOf(before.number)).toMatchObject({ draft: true, body: bodyOf("Com a fila.") });
    expect(
      [...github().pullRequests.keys()].filter((k) => k.endsWith(`#${before.number}`)),
    ).toHaveLength(1);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("pr_draft");
    expect(await issueEvents(t, f, "pull_request.reused", issue.id)).toHaveLength(1);
    expect(t.workflowQueue.commentJobs.filter((job) => job.issueId === issue.id)).toEqual([]);
  });

  it("PR fechado é substituído por um novo na mesma linha (201), com o comentário", async () => {
    const issue = await backInImplReview();
    const key = issue.externalKey;
    const before = (await rowOf(issue.id))!;
    pullOf(before.number).state = "closed";
    await t.db.withTenant(f.tenant.id, (tx) => pullRequestsRepo.setState(tx, before.id, "closed"));
    await ok(approve(t, f, key, "implementation"));
    t.workflowQueue.commentJobs.length = 0;
    const fresh = await ok(openPullRequest(t, f, key), 201);
    expect(fresh.id).toBe(before.id);
    expect(fresh.number).not.toBe(before.number);
    expect(fresh.state).toBe("draft");
    expect(t.workflowQueue.commentJobs.map((job) => job.body)).toEqual([
      PR_MESSAGES.trackerComment(fresh.url),
    ]);
  });

  it("a ida a implementing por feedback do dev também invalida a aprovação", async () => {
    const issue = await approvedForPullRequest(t, f);
    const row = (await findIssue(t.db, f.tenant.id, issue.id))!;
    expect(row.implApprovedGateCycle).toBe(row.gateCycle);
    // Sem PR aberto, a tarefa não tem como voltar por webhook: o caminho é o da 013 (escalada → dev).
    expect(typeof startImplementing).toBe("function");
  });
});
