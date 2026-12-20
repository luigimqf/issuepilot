// Preparação e simulação comuns de RF-023 e RF-024 (feature 014). O `/issue-pilot:approve` do checkpoint 2
// delega a abertura do PR ao agente `pr-writer`, que é um modelo: aqui ele é simulado com um título e um resumo
// de fixture. As ferramentas, o Git (com um `origin` local `--bare`) e o servidor são os reais; o GitHub é o
// fake, numa pasta que a API, o worker e o teste compartilham.
import { expect } from "@playwright/test";
import type { FakePullRequest } from "@issue-pilot/integrations";
import type { PullRequestRow } from "../../support/world.js";
import { cli } from "./cli.steps.js";
import type { World } from "./fixtures.js";
import { feedbacksOf, issueState, KEY, saveDelta, type FeedbackBody } from "./feedback.shared.js";
import {
  BRANCH,
  implementDelta,
  implemented,
  runGates,
  startGates,
  startImplementation,
} from "./implementacao.shared.js";
import { intakeSetup, INTAKE_TIMEOUT } from "./intake.shared.js";
import { callTool, SPEC_REPOSITORY } from "./spec.shared.js";

export const PR_TITLE = `feat(${KEY}): pagamento por Pix no checkout`;
export const PR_SUMMARY =
  "Gera o QR Code Pix no checkout e libera o pedido quando o pagamento confirma.";
export const REVIEWER = "rita-revisora";
/** Frase que o juiz fake do feedback reconhece contra "Nunca registrar dados pessoais em logs". */
export const REVIEW_AGAINST_RULE = "logar o CPF do cliente no payload completo, para depurar";
export const REVIEW_OK = "Trocar o cron por uma fila para o reprocessamento.";

export async function githubStore(world: World) {
  const { tenant } = await intakeSetup(world);
  return world.githubStore(tenant, SPEC_REPOSITORY);
}

/** O repositório `--bare` local passa a ser o "GitHub" do repositório vinculado: o fake lê o head dele. */
async function linkRemote(world: World): Promise<void> {
  if (world.data.remoteLinked) return;
  const session = await cli(world);
  expect(session.pushRemoteDir, "a sessão de CLI não tem o origin local").not.toBeNull();
  (await githubStore(world)).setRemote(session.pushRemoteDir!);
  world.data.remoteLinked = true;
}

/** A tarefa em `impl_review`, com os quatro gates aprovados na iteração 1. */
export async function inImplReview(world: World): Promise<void> {
  if (world.data.inImplReview) return;
  await implemented(world);
  await runGates(world);
  expect(await issueState(world)).toBe("impl_review");
  await linkRemote(world);
  world.data.inImplReview = true;
}

/** O `pr-writer` simulado: lê o contexto e abre o PR com o título e o resumo de fixture. */
export async function runPrCommand(world: World, key = KEY): Promise<void> {
  const context = await callTool(world, "get_pull_request_context", {
    issueKey: key,
    agent: "pr-writer",
  });
  if (context.isError) return;
  await callTool(world, "open_pull_request", {
    issueKey: key,
    title: PR_TITLE,
    summary: PR_SUMMARY,
    agent: "pr-writer",
  });
}

/** O comando `/issue-pilot:approve`: no checkpoint 2, a aprovação segue para a abertura do PR. */
export async function runApproveCommand(world: World, key: string = KEY): Promise<void> {
  const approved = await callTool(world, "approve_checkpoint", { issueKey: key });
  if (approved.isError) return;
  if (approved.text.includes("Abra o PR com o pr-writer")) await runPrCommand(world, key);
}

export async function pullRequestRow(world: World): Promise<PullRequestRow | null> {
  const { tenant } = await intakeSetup(world);
  return world.pullRequestOf(tenant, world.data.issueId as string);
}

/** O PR da tarefa no GitHub (fake). */
export async function githubPullRequest(world: World): Promise<FakePullRequest> {
  const row = await pullRequestRow(world);
  expect(row, "a tarefa não tem PR").not.toBeNull();
  const pull = (await githubStore(world))
    .pullRequests()
    .find((item) => item.number === row!.number);
  expect(pull, "o PR não existe no GitHub (fake)").toBeDefined();
  return pull!;
}

/** A tarefa em `pr_draft`, com o PR draft aberto pelo fluxo real. */
export async function inPrDraft(world: World): Promise<void> {
  if (world.data.inPrDraft) return;
  await inImplReview(world);
  await runApproveCommand(world);
  expect(await issueState(world), world.data.cliOutput as string).toBe("pr_draft");
  world.data.inPrDraft = true;
}

/** A tarefa em `in_code_review`, com o PR pronto para revisão. */
export async function inCodeReview(world: World): Promise<void> {
  if (world.data.inCodeReview) return;
  await inPrDraft(world);
  await runApproveCommand(world);
  expect(await issueState(world), world.data.cliOutput as string).toBe("in_code_review");
  world.data.inCodeReview = true;
}

export async function waitIssueState(world: World, state: string): Promise<void> {
  await expect
    .poll(() => issueState(world), {
      timeout: INTAKE_TIMEOUT,
      message: `${KEY} não chegou a ${state}`,
    })
    .toBe(state);
}

/** O revisor envia a revisão no PR da tarefa; o worker a processa depois da entrega. */
export async function review(
  world: World,
  state: "approved" | "changes_requested",
  body: string,
  comments: Array<{ body: string; path?: string; line?: number }> = [],
): Promise<void> {
  const { tenant } = await intakeSetup(world);
  const row = await pullRequestRow(world);
  const sent = await world.githubReview(tenant, SPEC_REPOSITORY, row!.number, {
    state,
    author: REVIEWER,
    body,
    comments,
  });
  expect(sent.status).toBe(202);
  world.data.deliveryId = sent.deliveryId;
  world.data.reviewUrl = sent.review.url;
}

export async function pullRequestEvent(
  world: World,
  action: "merged" | "closed" | "reopened",
): Promise<void> {
  const { tenant } = await intakeSetup(world);
  const row = await pullRequestRow(world);
  const sent = await world.githubPullRequestEvent(tenant, SPEC_REPOSITORY, row!.number, action);
  expect(sent.status).toBe(202);
  world.data.deliveryId = sent.deliveryId;
}

export async function reviewerFeedback(world: World): Promise<FeedbackBody & ReviewerFields> {
  const feedbacks = (await feedbacksOf(world)) as Array<FeedbackBody & ReviewerFields>;
  const found = feedbacks.find((item) => item.source === "reviewer");
  expect(found, "nenhum feedback do revisor foi gravado").toBeDefined();
  return found!;
}

/** O worker terminou de processar a revisão: o feedback do revisor está gravado. A tarefa não se move. */
export async function waitReviewerFeedback(world: World): Promise<void> {
  await expect
    .poll(
      async () =>
        ((await feedbacksOf(world)) as Array<{ source?: string }>).some(
          (item) => item.source === "reviewer",
        ),
      { timeout: INTAKE_TIMEOUT, message: "o pedido do revisor não virou feedback" },
    )
    .toBe(true);
}

export interface ReviewerFields {
  source: string;
  reviewerLogin: string | null;
  reviewUrl: string | null;
  affectedAcceptanceCriteria?: string[];
}

/**
 * O `/issue-pilot:dev` depois de mudanças pedidas: leva a tarefa de `in_code_review` a `implementing` e retoma
 * a branch, o `spec-writer` simulado salva o delta do feedback do revisor e o `implementer` simulado o
 * executa. Para antes dos gates.
 */
export async function runDevWithReviewerDelta(world: World): Promise<void> {
  const started = await startImplementation(world);
  expect(started.isError, started.text).toBe(false);
  const feedback = await reviewerFeedback(world);
  expect(feedback.pendingApplication).toBe(true);
  const saved = await saveDelta(world, KEY, feedback.id, "ok");
  expect(saved.isError, saved.text).toBe(false);
  // Os arquivos da spec mudaram: entram no commit da primeira tarefa do delta.
  await implementDelta(world);
}

/** Do delta do revisor de volta ao checkpoint 2: gates aprovados na iteração 1 do ciclo novo. */
export async function backToImplReview(world: World): Promise<void> {
  await runDevWithReviewerDelta(world);
  const opened = await startGates(world);
  expect(opened.isError, opened.text).toBe(false);
  await runGates(world);
  expect(await issueState(world)).toBe("impl_review");
}

export { BRANCH, KEY };
