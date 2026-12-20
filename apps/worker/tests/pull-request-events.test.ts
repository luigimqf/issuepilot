// Feature 014 (ADR-0018): o job `webhook.process` com uma entrega do GitHub sobre o PR de uma tarefa. Postgres
// real, fake de GitHub em memória e o julgamento do feedback trocável (o motor real entra no último bloco).
import { FakeFeedbackConflictJudge, FakeSpecConflictJudge } from "@issue-pilot/ai";
import { FakeEmbedder } from "@issue-pilot/ai/embeddings";
import {
  aiUsageRepo,
  createDbClient,
  feedbacksRepo,
  integrationsRepo,
  pullRequestsRepo,
  repositoriesRepo,
  rulesRepo,
  scopeChangesRepo,
  specsRepo,
  webhookDeliveriesRepo,
  type DbClient,
  type IssueRow,
} from "@issue-pilot/db";
import {
  WEBHOOK_EVENTS_JOB,
  WORKFLOW_QUEUE,
  type IssueState,
  type RuleConflictJobData,
  type RuleConflictJobResult,
} from "@issue-pilot/domain";
import {
  createIntegrationProviders,
  FAKE_GITHUB_REPOSITORIES,
  type IntegrationProviders,
} from "@issue-pilot/integrations";
import type { Job } from "bullmq";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createQueues, type WorkerDeps } from "../src/queues.js";
import {
  processPullRequestEvents,
  type PullRequestEventsDeps,
} from "../src/workflow/pull-request-events.js";
import {
  eventsOf,
  findIssue,
  seedWorkflowIssue,
  seedWorkflowTenant,
  syncRecorder,
  testVault,
  type SeedContext,
  type WorkflowTenant,
} from "./workflow-helpers.js";

const REPO = FAKE_GITHUB_REPOSITORIES.find((repo) => repo.fullName === "acme/payments")!;
const REVIEWER = "rita";
const RULE = "Nunca registrar dados pessoais em logs";

let db: DbClient;
let providers: IntegrationProviders;
let ctx: SeedContext;

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 3 });
  providers = createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" });
  ctx = { db, providers, vault: testVault() };
});
afterAll(() => db.close());

interface Fixture {
  t: WorkflowTenant;
  repositoryId: string;
  installationId: string;
  issue: IssueRow;
  pullRequestId: string;
  number: number;
}

let prNumber = 100;

/** Tenant com o GitHub conectado, `acme/payments` vinculado e uma tarefa com PR aberto no estado pedido. */
async function fixture(
  state: IssueState,
  prState: "draft" | "ready_for_review" | "changes_requested" | "closed" = "ready_for_review",
): Promise<Fixture> {
  const t = await seedWorkflowTenant(ctx);
  const installationId = uuidv7().slice(-10);
  await providers.fake!.gitAuth.verifyInstallationOwner("fake-ok", installationId);
  const repositoryId = uuidv7();
  await db.withTenant(t.tenantId, async (tx) => {
    await integrationsRepo.upsertConnectedIntegration(tx, {
      id: uuidv7(),
      tenantId: t.tenantId,
      kind: "git",
      provider: "github",
      status: "connected",
      externalAccount: "acme",
      externalAccountId: installationId,
      grantedScopes: [],
      encryptedCredentials: null,
      connectedBy: t.userId,
    });
    await repositoriesRepo.insertRepository(tx, {
      id: repositoryId,
      tenantId: t.tenantId,
      projectId: t.projectId,
      provider: "github",
      externalId: `${REPO.id}-${installationId}`,
      fullName: REPO.fullName,
      defaultBranch: "main",
    });
  });
  const issue = await seedWorkflowIssue(ctx, t, state, {
    issue: { branchName: "feat/PAG-1-pix" },
  });
  prNumber += 1;
  const number = prNumber;
  providers.fake!.state.pullRequests.set(`${REPO.fullName}#${number}`, {
    id: `PR_${number}`,
    number,
    url: `https://github.com/${REPO.fullName}/pull/${number}`,
    draft: prState === "draft",
    state: prState === "closed" ? "closed" : "open",
    head: "feat/PAG-1-pix",
    base: "main",
    reviews: [],
  });
  const row = await db.withTenant(t.tenantId, async (tx) => {
    const saved = await pullRequestsRepo.saveForIssue(tx, {
      id: uuidv7(),
      tenantId: t.tenantId,
      issueId: issue.id,
      repositoryId,
      externalId: `PR_${number}`,
      number,
      url: `https://github.com/${REPO.fullName}/pull/${number}`,
      headBranch: "feat/PAG-1-pix",
      baseBranch: "main",
    });
    return prState === "draft" ? saved : (await pullRequestsRepo.setState(tx, saved.id, prState))!;
  });
  return { t, repositoryId, installationId, issue, pullRequestId: row.id, number };
}

async function received(f: Fixture, eventType = "pull_request") {
  const deliveryId = uuidv7();
  const rowId = await db.withTenant(f.t.tenantId, (tx) =>
    webhookDeliveriesRepo.insertDelivery(tx, {
      id: uuidv7(),
      tenantId: f.t.tenantId,
      provider: "github",
      deliveryId,
      eventType,
    }),
  );
  return { rowId: rowId!, deliveryId };
}

const delivery = (f: Fixture, deliveryId: string) =>
  db.withTenant(f.t.tenantId, (tx) => webhookDeliveriesRepo.findDelivery(tx, "github", deliveryId));
const pullRequest = async (f: Fixture) =>
  (await db.withTenant(f.t.tenantId, (tx) => pullRequestsRepo.findByIssue(tx, f.issue.id)))!;
const feedbacks = (f: Fixture) =>
  db.withTenant(f.t.tenantId, (tx) => feedbacksRepo.listFeedbackByIssue(tx, f.issue.id));
const externalRepositoryId = (f: Fixture) => `${REPO.id}-${f.installationId}`;

const event = (f: Fixture, type: string, data: Record<string, unknown> = {}) => ({
  type: `pull_request.${type}`,
  externalId: externalRepositoryId(f),
  data: { number: f.number, ...data },
});

const OK: RuleConflictJobResult = {
  status: "ok",
  conflicts: [],
  documentConflicts: [],
  scopeChange: { detected: false, affectedAcceptanceCriteria: [], explanation: null },
};

function harness(verdict: RuleConflictJobResult | (() => RuleConflictJobResult) = OK) {
  const sync = syncRecorder();
  const judged: RuleConflictJobData[] = [];
  const errors: unknown[] = [];
  const deps: PullRequestEventsDeps = {
    db,
    providers,
    enqueueIssueSync: sync.enqueue,
    judgeFeedback: async (data) => {
      judged.push(data);
      return typeof verdict === "function" ? verdict() : verdict;
    },
    onProcessingError: (error) => errors.push(error),
  };
  return { deps, sync, judged, errors };
}

async function run(
  f: Fixture,
  deps: PullRequestEventsDeps,
  events: unknown[],
  options: { lastAttempt?: boolean; rowId?: string } = {},
) {
  const sent = options.rowId
    ? { rowId: options.rowId, deliveryId: "" }
    : await received(f, "pull_request");
  const outcome = await processPullRequestEvents(
    deps,
    { tenantId: f.t.tenantId, deliveryRowId: sent.rowId, provider: "github", events } as never,
    { lastAttempt: options.lastAttempt ?? false },
  );
  return { outcome, ...sent };
}

let reviewSeq = 5000;

/** O revisor envia a revisão no fake e o evento normalizado chega ao job. */
function requestChanges(
  f: Fixture,
  body = "Trocar o cron por fila.",
  comments: Array<{ body: string; path: string | null; line: number | null }> = [],
) {
  reviewSeq += 1;
  const id = String(reviewSeq);
  const url = `https://github.com/${REPO.fullName}/pull/${f.number}#pullrequestreview-${id}`;
  providers.fake!.state.addReview(REPO.fullName, f.number, {
    id,
    state: "changes_requested",
    author: REVIEWER,
    body,
    url,
    submittedAt: new Date().toISOString(),
    comments: comments.map((comment, index) => ({
      id: `${id}${index}`,
      author: REVIEWER,
      createdAt: new Date().toISOString(),
      ...comment,
    })),
  });
  return {
    id,
    url,
    event: event(f, "changes_requested", { reviewId: id, reviewerLogin: REVIEWER, reviewUrl: url }),
  };
}

describe("webhook.process (GitHub) — merge, fechamento, reabertura e aprovação", () => {
  it("merge em in_code_review: tarefa em done, PR merged, evento e sincronização", async () => {
    const f = await fixture("in_code_review");
    const { deps, sync } = harness();
    const { outcome, deliveryId } = await run(f, deps, [event(f, "merged")]);
    expect(outcome).toBe("processed");
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("done");
    expect((await pullRequest(f)).state).toBe("merged");
    expect((await delivery(f, deliveryId))!.status).toBe("processed");
    expect(sync.jobs).toEqual([{ tenantId: f.t.tenantId, issueId: f.issue.id }]);
    const [transition] = (await eventsOf(ctx, f.t, "issue.transitioned", f.issue.id)).slice(-1);
    expect(transition).toMatchObject({
      actorType: "webhook",
      actorId: "github",
      fromState: "in_code_review",
      toState: "done",
      payload: { trigger: "pull_request", reason: "merged", pullRequestId: f.pullRequestId },
    });
    expect(await eventsOf(ctx, f.t, "pull_request.merged", f.issue.id)).toHaveLength(1);
  });

  it("merge fora da revisão (P4): a tarefa em implementing também vai a done", async () => {
    const f = await fixture("implementing", "changes_requested");
    const { deps } = harness();
    await run(f, deps, [event(f, "merged")]);
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("done");
    const [transition] = (await eventsOf(ctx, f.t, "issue.transitioned", f.issue.id)).slice(-1);
    expect(transition!.payload).toMatchObject({ reason: "merged_outside_review" });
  });

  it("merge com a tarefa num estado sem saída para done: só o PR muda", async () => {
    const f = await fixture("spec_review", "ready_for_review");
    const { deps, sync } = harness();
    const { outcome } = await run(f, deps, [event(f, "merged")]);
    expect(outcome).toBe("processed");
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("spec_review");
    expect((await pullRequest(f)).state).toBe("merged");
    expect(sync.jobs).toEqual([]);
  });

  it("fechado sem merge em in_code_review: escalated com o motivo", async () => {
    const f = await fixture("in_code_review");
    const { deps, sync } = harness();
    await run(f, deps, [event(f, "closed")]);
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("escalated");
    expect((await pullRequest(f)).state).toBe("closed");
    const [transition] = (await eventsOf(ctx, f.t, "issue.transitioned", f.issue.id)).slice(-1);
    expect(transition).toMatchObject({
      actorType: "webhook",
      toState: "escalated",
      payload: { trigger: "pull_request", reason: "pr_closed_unmerged" },
    });
    expect(sync.jobs).toHaveLength(1);
  });

  it("fechado fora da revisão: o PR fica closed e a tarefa não se move", async () => {
    const f = await fixture("pr_draft", "draft");
    const { deps, sync } = harness();
    await run(f, deps, [event(f, "closed")]);
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("pr_draft");
    expect((await pullRequest(f)).state).toBe("closed");
    expect(await eventsOf(ctx, f.t, "pull_request.closed", f.issue.id)).toHaveLength(1);
    expect(sync.jobs).toEqual([]);
  });

  it("reaberto: volta a draft ou a pronto, conforme o GitHub", async () => {
    const f = await fixture("escalated", "closed");
    const { deps } = harness();
    await run(f, deps, [event(f, "reopened", { draft: false })]);
    expect((await pullRequest(f)).state).toBe("ready_for_review");
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("escalated");
  });

  it("aprovação do revisor: PR approved, tarefa em in_code_review e o evento com o revisor e o link", async () => {
    const f = await fixture("in_code_review");
    const { deps, sync, judged } = harness();
    const reviewUrl = `https://github.com/${REPO.fullName}/pull/${f.number}#pullrequestreview-1`;
    await run(f, deps, [
      event(f, "review_approved", { reviewId: "1", reviewerLogin: REVIEWER, reviewUrl }),
    ]);
    expect((await pullRequest(f)).state).toBe("approved");
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("in_code_review");
    const [submitted] = await eventsOf(ctx, f.t, "pull_request.review_submitted", f.issue.id);
    expect(submitted).toMatchObject({
      actorType: "webhook",
      payload: { state: "approved", reviewerLogin: REVIEWER, reviewUrl },
    });
    expect(sync.jobs).toEqual([]);
    expect(judged).toEqual([]);
  });

  it("entrega repetida depois do merge: nada muda e a entrega fica ignored", async () => {
    const f = await fixture("in_code_review");
    const { deps, sync } = harness();
    await run(f, deps, [event(f, "merged")]);
    const again = await run(f, deps, [event(f, "closed")]);
    expect(again.outcome).toBe("ignored");
    expect((await delivery(f, again.deliveryId))!.status).toBe("ignored");
    expect((await pullRequest(f)).state).toBe("merged");
    expect(sync.jobs).toHaveLength(1);
  });

  it("PR que não é de uma tarefa, evento fora do formato e dados inválidos do job", async () => {
    const f = await fixture("in_code_review");
    const { deps } = harness();
    const unknown = await run(f, deps, [{ ...event(f, "merged"), data: { number: 999_999 } }]);
    expect(unknown.outcome).toBe("ignored");
    expect((await delivery(f, unknown.deliveryId))!.status).toBe("ignored");
    const malformed = await run(f, deps, [{ type: "pull_request.merged" }, null, "x"]);
    expect(malformed.outcome).toBe("ignored");
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("in_code_review");
    expect(
      await processPullRequestEvents(deps, { tenantId: "x", events: [] } as never, {
        lastAttempt: false,
      }),
    ).toBe("skipped");
  });

  it("o PR de outro tenant com o mesmo número não é tocado", async () => {
    const mine = await fixture("in_code_review");
    const other = await fixture("in_code_review");
    const { deps } = harness();
    // O id do repositório no fornecedor é o do outro tenant: neste tenant ele não existe.
    const { outcome } = await run(mine, deps, [
      { ...event(other, "merged"), data: { number: other.number } },
    ]);
    expect(outcome).toBe("ignored");
    expect((await findIssue(ctx, other.t, other.issue.id)).state).toBe("in_code_review");
  });
});

describe("webhook.process (GitHub) — mudanças pedidas", () => {
  it("em in_code_review: lê a revisão, julga e grava o feedback aceito; a tarefa espera o dev em in_code_review", async () => {
    const f = await fixture("in_code_review");
    const { deps, sync, judged } = harness();
    const review = requestChanges(f, "Trocar o cron por fila.", [
      { body: "Pode disparar duas vezes.", path: "src/pix.ts", line: 12 },
      { body: "Falta o teste.", path: "src/fila.ts", line: null },
    ]);
    const { outcome, deliveryId } = await run(f, deps, [review.event]);
    expect(outcome).toBe("processed");
    const text =
      "Trocar o cron por fila.\n\nsrc/pix.ts:12 Pode disparar duas vezes.\n\nsrc/fila.ts Falta o teste.";
    expect(judged).toEqual([
      {
        tenantId: f.t.tenantId,
        issueId: f.issue.id,
        repositoryId: f.repositoryId,
        subject: "feedback",
        text,
      },
    ]);
    const [feedback] = await feedbacks(f);
    expect(feedback).toMatchObject({
      checkpoint: "pull_request",
      source: "reviewer",
      authorUserId: null,
      reviewerLogin: REVIEWER,
      repositoryId: f.repositoryId,
      body: text,
      outcome: "accepted",
      conflicts: [],
      externalReviewId: review.id,
      externalReviewUrl: review.url,
      resultingSpecVersion: null,
    });
    // Quem leva a tarefa a implementing é o dev, com o /issue-pilot:dev (2026-12-19): o webhook não a move.
    const issue = await findIssue(ctx, f.t, f.issue.id);
    expect(issue.state).toBe("in_code_review");
    expect(issue.gateCycle).toBe(f.issue.gateCycle);
    expect((await pullRequest(f)).state).toBe("changes_requested");
    expect((await delivery(f, deliveryId))!.status).toBe("processed");
    expect(sync.jobs).toEqual([]);

    const [submitted] = await eventsOf(ctx, f.t, "feedback.submitted", f.issue.id);
    expect(submitted).toMatchObject({
      actorType: "webhook",
      actorId: "github",
      payload: {
        feedbackId: feedback!.id,
        checkpoint: "pull_request",
        outcome: "accepted",
        reviewerLogin: REVIEWER,
        reviewUrl: review.url,
      },
    });
    const [reviewed] = await eventsOf(ctx, f.t, "pull_request.review_submitted", f.issue.id);
    expect(reviewed!.payload).toMatchObject({
      state: "changes_requested",
      reviewerLogin: REVIEWER,
      reviewUrl: review.url,
      feedbackId: feedback!.id,
    });
    const transitions = await eventsOf(ctx, f.t, "issue.transitioned", f.issue.id);
    expect(transitions.filter((item) => item.toState === "implementing")).toEqual([]);
    // O texto da revisão não vai para evento nenhum.
    const all = await db.withTenant(f.t.tenantId, async () => [
      ...(await eventsOf(ctx, f.t, "feedback.submitted", f.issue.id)),
      ...(await eventsOf(ctx, f.t, "pull_request.review_submitted", f.issue.id)),
      ...(await eventsOf(ctx, f.t, "issue.transitioned", f.issue.id)),
    ]);
    expect(JSON.stringify(all.map((item) => item.payload))).not.toContain("cron");
  });

  it("os segredos do texto do revisor são trocados antes de julgar e de gravar", async () => {
    const f = await fixture("in_code_review");
    const { deps, judged } = harness();
    const secret = ["ghp", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8"].join("_");
    await run(f, deps, [requestChanges(f, `Use o token ${secret} no teste.`).event]);
    expect(judged[0]!.text).not.toContain(secret);
    expect((await feedbacks(f))[0]!.body).toBe("Use o token [segredo removido] no teste.");
  });

  it("conflito com regra blocker ou com documento: recusado, tarefa em in_code_review sem pendência", async () => {
    const f = await fixture("in_code_review");
    const ruleVersionId = uuidv7();
    const documentVersionId = uuidv7();
    const { deps } = harness({
      status: "ok",
      conflicts: [
        {
          ruleVersionId,
          ruleTitle: RULE,
          ruleVersion: 3,
          severity: "blocker",
          explanation: "Registra CPF em log.",
        },
      ],
      documentConflicts: [
        {
          documentId: uuidv7(),
          documentVersionId,
          title: "politica-lgpd.pdf",
          version: 2,
          explanation: "A política proíbe.",
        },
      ],
      // A mudança de escopo vista junto não importa: o pedido já foi recusado.
      scopeChange: { detected: true, affectedAcceptanceCriteria: ["AC-2"], explanation: "x" },
    });
    await run(f, deps, [requestChanges(f, "logar o CPF do cliente").event]);
    const [feedback] = await feedbacks(f);
    expect(feedback).toMatchObject({ outcome: "rejected_conflict", scopeVerdict: null });
    expect(feedback!.conflicts).toEqual([
      { source: "rule", ruleVersionId, severity: "blocker", explanation: "Registra CPF em log." },
      expect.objectContaining({ source: "document", documentVersionId, severity: "blocker" }),
    ]);
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("in_code_review");
    expect((await pullRequest(f)).state).toBe("changes_requested");
    const [submitted] = await eventsOf(ctx, f.t, "feedback.submitted", f.issue.id);
    expect(submitted!.payload).toMatchObject({
      outcome: "rejected_conflict",
      ruleVersionIds: [ruleVersionId],
      documentVersionIds: [documentVersionId],
    });
    expect(submitted!.ruleVersionIds).toEqual([ruleVersionId]);
  });

  it("regra warning não barra o revisor (P3)", async () => {
    const f = await fixture("in_code_review");
    const { deps } = harness({
      ...OK,
      conflicts: [
        {
          ruleVersionId: uuidv7(),
          ruleTitle: "Evitar dependências novas sem ADR",
          ruleVersion: 1,
          severity: "warning",
          explanation: "Pede uma dependência nova.",
        },
      ],
    } as RuleConflictJobResult);
    await run(f, deps, [requestChanges(f, "adicionar a lib de filas").event]);
    expect((await feedbacks(f))[0]).toMatchObject({ outcome: "accepted" });
  });

  it("mudança de escopo (P2): fica no feedback, sem ScopeChange nem needs_info", async () => {
    const f = await fixture("in_code_review");
    const { deps } = harness({
      ...OK,
      scopeChange: {
        detected: true,
        affectedAcceptanceCriteria: ["AC-2"],
        explanation: "Remove o e-mail de confirmação.",
      },
    } as RuleConflictJobResult);
    await run(f, deps, [requestChanges(f, "não precisa mandar e-mail").event]);
    const [feedback] = await feedbacks(f);
    expect(feedback).toMatchObject({
      outcome: "scope_change",
      scopeVerdict: {
        affectedAcceptanceCriteria: ["AC-2"],
        explanation: "Remove o e-mail de confirmação.",
      },
    });
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("in_code_review");
    expect(
      await db.withTenant(f.t.tenantId, (tx) =>
        scopeChangesRepo.listByFeedbackIds(tx, [feedback!.id]),
      ),
    ).toEqual([]);
  });

  it("outra revisão com o pedido aceito ainda sem versão: não julga nem grava; fica pendente no PR", async () => {
    const f = await fixture("in_code_review");
    const { deps, judged } = harness();
    await run(f, deps, [requestChanges(f, "Trocar o cron por fila.").event]);
    const second = requestChanges(f, "Também quero outro nome para a fila.");
    const { outcome } = await run(f, deps, [second.event]);
    expect(outcome).toBe("processed");
    expect(judged).toHaveLength(1);
    expect(await feedbacks(f)).toHaveLength(1);
    expect(await pullRequest(f)).toMatchObject({
      state: "changes_requested",
      pendingReviewLogin: REVIEWER,
      pendingReviewUrl: second.url,
    });
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("in_code_review");
  });

  it("depois de um pedido recusado, a revisão seguinte é julgada e vira feedback", async () => {
    const f = await fixture("in_code_review");
    let verdict: RuleConflictJobResult = {
      ...OK,
      conflicts: [
        {
          ruleVersionId: uuidv7(),
          ruleTitle: RULE,
          ruleVersion: 3,
          severity: "blocker",
          explanation: "Registra CPF em log.",
        },
      ],
    } as RuleConflictJobResult;
    const { deps, judged } = harness(() => verdict);
    await run(f, deps, [requestChanges(f, "logar o CPF do cliente").event]);
    verdict = OK;
    await run(f, deps, [requestChanges(f, "Trocar o cron por fila.").event]);
    expect(judged).toHaveLength(2);
    expect((await feedbacks(f)).map((item) => item.outcome).sort()).toEqual([
      "accepted",
      "rejected_conflict",
    ]);
  });

  it("fora de in_code_review (P5): sem feedback nem julgamento; a revisão fica pendente no PR", async () => {
    const f = await fixture("implementing", "changes_requested");
    const { deps, sync, judged } = harness();
    const review = requestChanges(f, "Também quero outro nome.");
    const { outcome } = await run(f, deps, [review.event]);
    expect(outcome).toBe("processed");
    expect(judged).toEqual([]);
    expect(await feedbacks(f)).toEqual([]);
    expect(await pullRequest(f)).toMatchObject({
      state: "changes_requested",
      pendingReviewLogin: REVIEWER,
      pendingReviewUrl: review.url,
    });
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("implementing");
    expect(sync.jobs).toEqual([]);
    const [reviewed] = await eventsOf(ctx, f.t, "pull_request.review_submitted", f.issue.id);
    expect(reviewed!.payload).toMatchObject({
      state: "changes_requested",
      reviewerLogin: REVIEWER,
    });
    expect(reviewed!.payload).not.toHaveProperty("feedbackId");
  });

  it("num PR ainda draft, o PR continua draft com a revisão pendente", async () => {
    const f = await fixture("pr_draft", "draft");
    const { deps } = harness();
    await run(f, deps, [requestChanges(f).event]);
    expect(await pullRequest(f)).toMatchObject({ state: "draft", pendingReviewLogin: REVIEWER });
  });

  it("revisão sem texto nenhum: não há o que julgar; fica pendente no PR", async () => {
    const f = await fixture("in_code_review");
    const { deps, judged } = harness();
    await run(f, deps, [requestChanges(f, "   ").event]);
    expect(judged).toEqual([]);
    expect(await feedbacks(f)).toEqual([]);
    expect(await pullRequest(f)).toMatchObject({
      state: "changes_requested",
      pendingReviewLogin: REVIEWER,
    });
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("in_code_review");
  });

  it("validação indisponível: o job falha para tentar de novo, sem gravar nada", async () => {
    const f = await fixture("in_code_review");
    const { deps } = harness({ status: "unavailable" });
    const review = requestChanges(f);
    const sent = await received(f, "pull_request_review");
    await expect(
      processPullRequestEvents(
        deps,
        {
          tenantId: f.t.tenantId,
          deliveryRowId: sent.rowId,
          provider: "github",
          events: [review.event],
        } as never,
        { lastAttempt: false },
      ),
    ).rejects.toThrow();
    expect(await feedbacks(f)).toEqual([]);
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("in_code_review");
    expect((await delivery(f, sent.deliveryId))!.status).toBe("received");
  });

  it("na última tentativa: entrega failed, PR changes_requested com a revisão pendente, tarefa parada", async () => {
    const f = await fixture("in_code_review");
    const { deps, errors } = harness({ status: "unavailable" });
    const review = requestChanges(f);
    const { outcome, deliveryId } = await run(f, deps, [review.event], { lastAttempt: true });
    expect(outcome).toBe("failed");
    expect(await delivery(f, deliveryId)).toMatchObject({ status: "failed", error: "internal" });
    expect(await pullRequest(f)).toMatchObject({
      state: "changes_requested",
      pendingReviewLogin: REVIEWER,
      pendingReviewUrl: review.url,
    });
    expect(await feedbacks(f)).toEqual([]);
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("in_code_review");
    expect(errors).toHaveLength(1);
  });

  it("GitHub fora ao ler a revisão: mesma retomada, sem julgar", async () => {
    const f = await fixture("in_code_review");
    const { deps, judged } = harness();
    const review = requestChanges(f);
    providers.fake!.state.githubFailure = "get_review";
    try {
      const sent = await received(f, "pull_request_review");
      await expect(
        processPullRequestEvents(
          deps,
          {
            tenantId: f.t.tenantId,
            deliveryRowId: sent.rowId,
            provider: "github",
            events: [review.event],
          } as never,
          { lastAttempt: false },
        ),
      ).rejects.toThrow();
    } finally {
      providers.fake!.state.githubFailure = null;
    }
    expect(judged).toEqual([]);
  });

  it("o job refeito depois de gravar não cria outro feedback nem julga de novo", async () => {
    const f = await fixture("in_code_review");
    const { deps, judged } = harness();
    const review = requestChanges(f);
    const first = await run(f, deps, [review.event]);
    const again = await run(f, deps, [review.event], { rowId: first.rowId });
    expect(again.outcome).toBe("processed");
    expect(await feedbacks(f)).toHaveLength(1);
    expect(judged).toHaveLength(1);
  });

  it("a tarefa saiu de in_code_review enquanto a revisão era julgada: sem feedback, revisão pendente", async () => {
    const f = await fixture("in_code_review");
    const other = harness();
    const { deps } = harness(() => OK);
    const review = requestChanges(f);
    // O PR é fechado (outra entrega) entre a leitura e a gravação.
    const racing: PullRequestEventsDeps = {
      ...deps,
      judgeFeedback: async (data) => {
        await run(f, other.deps, [event(f, "closed")]);
        return deps.judgeFeedback(data);
      },
    };
    await run(f, racing, [review.event]);
    expect(await feedbacks(f)).toEqual([]);
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("escalated");
    expect((await pullRequest(f)).state).toBe("closed");
  });
});

describe("fila workflow: a entrega do GitHub com o motor real do feedback", () => {
  it("o pedido que fere a regra é recusado citando a versão dela, e o consumo da IA fica na tarefa", async () => {
    const f = await fixture("in_code_review");
    const rule = await db.withTenant(f.t.tenantId, async (tx) => {
      await specsRepo.insertSpecVersion(tx, {
        specId: uuidv7(),
        versionId: uuidv7(),
        tenantId: f.t.tenantId,
        issueId: f.issue.id,
        baseVersion: 0,
        repositoryId: f.repositoryId,
        contentMd: "# Spec",
        planJson: {},
        contentSha256: "a".repeat(64),
        acceptanceCriteria: [{ code: "AC-1", text: "O cliente gera um QR Code Pix." }],
        sources: { ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc" },
        createdBy: f.t.userId,
        addedTasks: [],
        invalidatedCodes: [],
      });
      return rulesRepo.insertRule(tx, {
        id: uuidv7(),
        versionId: uuidv7(),
        tenantId: f.t.tenantId,
        scopeType: "tenant",
        scopeId: null,
        title: RULE,
        description: "Descrição.",
        category: "compliance",
        severity: "blocker",
        createdBy: f.t.userId,
      });
    });
    const sync = syncRecorder();
    const feedbackJudge = new FakeFeedbackConflictJudge();
    const deps = {
      ...ctx,
      specConflict: new FakeSpecConflictJudge(),
      feedbackConflict: feedbackJudge,
      embedder: new FakeEmbedder(),
      enqueueIssueSync: sync.enqueue,
    } as unknown as WorkerDeps;
    const queue = createQueues(deps).find((q) => q.name === WORKFLOW_QUEUE)!;
    const review = requestChanges(f, "logar o CPF do cliente no payload completo");
    const sent = await received(f, "pull_request_review");
    const outcome = await queue.processor({
      name: WEBHOOK_EVENTS_JOB,
      data: {
        tenantId: f.t.tenantId,
        deliveryRowId: sent.rowId,
        provider: "github",
        events: [review.event],
      },
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as Job);
    expect(outcome).toBe("processed");
    const [feedback] = await feedbacks(f);
    expect(feedback).toMatchObject({ outcome: "rejected_conflict", source: "reviewer" });
    expect(feedback!.conflicts).toEqual([
      expect.objectContaining({
        source: "rule",
        ruleVersionId: rule.currentVersionId,
        severity: "blocker",
      }),
    ]);
    expect((await findIssue(ctx, f.t, f.issue.id)).state).toBe("in_code_review");
    expect(feedbackJudge.calls).toHaveLength(1);
    const usage = (await db.withTenant(f.t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx))).filter(
      (row) => row.issueId === f.issue.id,
    );
    expect(usage.length).toBeGreaterThan(0);
  });
});
