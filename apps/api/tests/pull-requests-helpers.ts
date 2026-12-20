// Preparação comum dos testes da feature 014 (PR draft, checkpoints 2 e 3, revisão de terceiro).
// O GitHub é o fake em memória (`t.integrations.state`); o worker é simulado: o teste grava o que ele gravaria.
import type { Feedback, Issue, PullRequest, PullRequestContext } from "@issue-pilot/contracts";
import { PR_BODY_SECTIONS } from "@issue-pilot/contracts";
import {
  feedbacksRepo,
  pullRequestsRepo,
  type FeedbackInsert,
  type IssueRow,
} from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import {
  branchOf,
  COMMIT,
  inGates,
  recordAll,
  startImplementing,
  type ApiError,
} from "./gates-helpers.js";
import { call, findIssue, type TestApp } from "./helpers.js";
import { ok, type SpecFixture } from "./spec-helpers.js";

export const REPO = "acme/payments";
export const REVIEWER = "rita";

export const titleOf = (key: string) => `feat(${key}): pagamento por Pix`;
export const bodyOf = (text = "Paga boletos por Pix.") =>
  PR_BODY_SECTIONS.map((title) => `## ${title}\n\n${title === "Resumo" ? text : "…"}`).join("\n\n");

/** O head da branch da tarefa no GitHub (fake): por padrão, o commit que os gates aprovaram. */
export function pushBranch(t: TestApp, key: string, sha = COMMIT): void {
  t.integrations.state.branchHeads.set(`${REPO}@${branchOf(key)}`, sha);
}

/** Tarefa em `impl_review`, com os quatro gates aprovados no commit `COMMIT`. */
export async function inImplReview(t: TestApp, f: SpecFixture): Promise<IssueRow> {
  const issue = await inGates(t, f);
  const moved = await recordAll(t, f, issue.externalKey);
  if (moved.state !== "impl_review") throw new Error(`estado inesperado: ${moved.state}`);
  return (await findIssue(t.db, f.tenant.id, issue.id))!;
}

export const approve = (
  t: TestApp,
  f: SpecFixture,
  key: string,
  checkpoint: "plan" | "implementation" | "pull_request",
  options: { specVersion?: number; token?: string; headers?: Record<string, string> } = {},
) =>
  call<Issue & ApiError>(t.baseUrl, "POST", `/issues/${key}/approvals`, {
    token: options.token ?? f.dev,
    body: { checkpoint, specVersion: options.specVersion ?? 1 },
    headers: options.headers,
  });

export const openPullRequest = (
  t: TestApp,
  f: SpecFixture,
  key: string,
  over: Record<string, unknown> = {},
  token = f.dev,
) =>
  call<PullRequest & ApiError & { details?: unknown[] }>(
    t.baseUrl,
    "POST",
    `/issues/${key}/pull-request`,
    {
      token,
      body: { title: titleOf(key), body: bodyOf(), headBranch: branchOf(key), ...over },
    },
  );

export const getPullRequest = (t: TestApp, f: SpecFixture, key: string, token = f.dev) =>
  call<PullRequest & ApiError>(t.baseUrl, "GET", `/issues/${key}/pull-request`, { token });

export const getContext = (t: TestApp, f: SpecFixture, key: string, token = f.dev) =>
  call<PullRequestContext & ApiError>(t.baseUrl, "GET", `/issues/${key}/pull-request/context`, {
    token,
  });

/** Checkpoint 2 aprovado e a branch enviada: falta só abrir o PR. */
export async function approvedForPullRequest(t: TestApp, f: SpecFixture): Promise<IssueRow> {
  const issue = await inImplReview(t, f);
  await ok(approve(t, f, issue.externalKey, "implementation"));
  pushBranch(t, issue.externalKey);
  return (await findIssue(t.db, f.tenant.id, issue.id))!;
}

export async function inPrDraft(t: TestApp, f: SpecFixture): Promise<IssueRow> {
  const issue = await approvedForPullRequest(t, f);
  await ok(openPullRequest(t, f, issue.externalKey), 201);
  return (await findIssue(t.db, f.tenant.id, issue.id))!;
}

export async function inCodeReview(t: TestApp, f: SpecFixture): Promise<IssueRow> {
  const issue = await inPrDraft(t, f);
  await ok(approve(t, f, issue.externalKey, "pull_request"));
  return (await findIssue(t.db, f.tenant.id, issue.id))!;
}

/**
 * O que o worker grava quando o revisor pede mudanças com a tarefa em `in_code_review`: o feedback de origem
 * `reviewer` e o PR em `changes_requested`. A tarefa não se move (2026-12-19).
 */
export async function reviewerRequestedChanges(
  t: TestApp,
  f: SpecFixture,
  issue: IssueRow,
  over: Partial<FeedbackInsert> = {},
): Promise<string> {
  const id = uuidv7();
  const reviewId = String(Date.now());
  await t.db.withTenant(f.tenant.id, async (tx) => {
    await feedbacksRepo.insertFeedback(tx, {
      id,
      tenantId: f.tenant.id,
      issueId: issue.id,
      repositoryId: f.repositoryId,
      checkpoint: "pull_request",
      source: "reviewer",
      authorUserId: null,
      reviewerLogin: REVIEWER,
      body: "Trocar o cron por uma fila.",
      outcome: "accepted",
      externalReviewId: reviewId,
      externalReviewUrl: `https://github.com/${REPO}/pull/1#pullrequestreview-${reviewId}`,
      ...over,
    });
    const pullRequest = (await pullRequestsRepo.findByIssue(tx, issue.id, { lock: "update" }))!;
    await pullRequestsRepo.setState(tx, pullRequest.id, "changes_requested", {
      pendingReview: null,
    });
  });
  return id;
}

/** O revisor pediu mudanças e o dev rodou o `/issue-pilot:dev`: a tarefa de volta em `implementing`. */
export async function reviewerRequestedAndDevResumed(
  t: TestApp,
  f: SpecFixture,
  issue: IssueRow,
  over: Partial<FeedbackInsert> = {},
): Promise<string> {
  const id = await reviewerRequestedChanges(t, f, issue, over);
  await ok(startImplementing(t, f, issue.externalKey));
  return id;
}

export const feedbackOf = async (t: TestApp, f: SpecFixture, key: string, id: string) =>
  (
    await ok(
      call<{ data: Feedback[] }>(t.baseUrl, "GET", `/issues/${key}/feedback`, { token: f.dev }),
    )
  ).data.find((item) => item.id === id)!;

export { branchOf, COMMIT };
