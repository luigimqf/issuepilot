// Preparação comum dos testes da feature 012 (feedback, override e mudança de escopo). O worker é simulado
// (`FakeWorkflowQueue`): o teste diz o veredito do julgamento e lê os comentários enfileirados.
import type { Feedback, Override, ScopeChange } from "@issue-pilot/contracts";
import { eventsRepo, issuesRepo, type IssueRow } from "@issue-pilot/db";
import type { RuleConflictJobResult } from "@issue-pilot/domain";
import { call, findIssue, type TestApp } from "./helpers.js";
import {
  contentMd,
  generating,
  healthyTenant,
  ok,
  resetQueue,
  reviewed,
  save,
  versionBody,
  type SpecFixture,
} from "./spec-helpers.js";

export type ApiError = { code?: string; message?: string };
export type FeedbackResponse = Feedback & ApiError;

export const NO_SCOPE = { detected: false, affectedAcceptanceCriteria: [], explanation: null };
export const SCOPE = {
  detected: true,
  affectedAcceptanceCriteria: ["AC-2"],
  explanation: "O feedback dispensa o que o AC-2 exige.",
};

/** Veredito do "worker" para um feedback (o padrão é sem conflito e sem mudança de escopo). */
export const verdict = (
  overrides: Partial<Extract<RuleConflictJobResult, { status: "ok" }>> = {},
): RuleConflictJobResult => ({
  status: "ok",
  conflicts: [],
  documentConflicts: [],
  scopeChange: NO_SCOPE,
  ...overrides,
});

export const ruleFinding = (
  f: SpecFixture,
  severity: "blocker" | "warning" = "blocker",
  ruleVersionId = f.ruleVersionId,
  ruleTitle = f.ruleTitle,
) => ({
  ruleVersionId,
  ruleTitle,
  ruleVersion: 1,
  severity,
  explanation: "O feedback pede para registrar o CPF nos logs.",
});

export function resetFeedbackQueue(t: TestApp): void {
  resetQueue(t);
  const queue = t.workflowQueue;
  queue.commentJobs.length = 0;
  queue.cancelledComments.length = 0;
  queue.failComments = false;
  queue.conflictResult = verdict();
}

export { healthyTenant, reviewed, generating, ok, save, versionBody, contentMd };
export type { SpecFixture };

/**
 * Leva a tarefa pelos estados dados, gravando como a máquina de estados gravaria (sem conferir o ator): para
 * chegar a estados que as rotas das features 013 e 014 ainda não alcançam.
 */
export async function moveThrough(
  t: TestApp,
  f: SpecFixture,
  issue: IssueRow,
  states: Array<IssueRow["state"]>,
): Promise<IssueRow> {
  let current = issue;
  for (const to of states) {
    current = (await t.db.withTenant(f.tenant.id, (tx) =>
      issuesRepo.applyTransition(tx, {
        issue: current,
        to,
        effects: {},
        actor: { actorType: "system", actorId: "test" },
        payload: { trigger: "test" },
      }),
    ))!;
  }
  return current;
}

/** Tarefa em `impl_review` (checkpoint 2), com a v1 da spec aprovada. */
export async function implReview(t: TestApp, f: SpecFixture): Promise<IssueRow> {
  const issue = await reviewed(t, f);
  await ok(
    call(t.baseUrl, "POST", `/issues/${issue.externalKey}/approvals`, {
      token: f.dev,
      body: { checkpoint: "plan", specVersion: 1 },
    }),
  );
  const approved = (await findIssue(t.db, f.tenant.id, issue.id))!;
  return moveThrough(t, f, approved, ["implementing", "quality_check", "impl_review"]);
}

export const send = (
  t: TestApp,
  f: SpecFixture,
  key: string,
  body: string,
  options: { token?: string; justification?: string | null; repositoryId?: string } = {},
) =>
  call<FeedbackResponse>(t.baseUrl, "POST", `/issues/${key}/feedback`, {
    token: options.token ?? f.dev,
    body: {
      repositoryId: options.repositoryId ?? f.repositoryId,
      body,
      ...(options.justification !== undefined
        ? { warningJustification: options.justification }
        : {}),
    },
  });

export const listFeedback = (t: TestApp, f: SpecFixture, key: string, token = f.dev) =>
  call<{ data: Feedback[] } & ApiError>(t.baseUrl, "GET", `/issues/${key}/feedback`, { token });

/** Feedback recusado pela regra blocker do tenant, enviado pelo dev. */
export async function rejected(t: TestApp, f: SpecFixture, key: string): Promise<Feedback> {
  t.workflowQueue.conflictResult = verdict({ conflicts: [ruleFinding(f)] });
  const res = await ok(send(t, f, key, "logar o CPF do cliente para depurar"), 201);
  t.workflowQueue.conflictResult = verdict();
  return res;
}

export const requestOverride = (
  t: TestApp,
  f: SpecFixture,
  feedbackId: string,
  options: { token?: string; justification?: string } = {},
) =>
  call<{ data: Override[] } & ApiError>(t.baseUrl, "POST", `/feedback/${feedbackId}/overrides`, {
    token: options.token ?? f.dev,
    body: {
      justification: options.justification ?? "exigência do cliente, aprovada pelo jurídico",
    },
  });

export const decideOverride = (
  t: TestApp,
  overrideId: string,
  token: string,
  decision: "approved" | "denied",
  note?: string,
) =>
  call<Override & ApiError>(t.baseUrl, "POST", `/overrides/${overrideId}/decision`, {
    token,
    body: { decision, ...(note !== undefined ? { note } : {}) },
  });

export const decideScopeChange = (
  t: TestApp,
  scopeChangeId: string,
  token: string,
  decision: "approved" | "rejected",
  note?: string,
) =>
  call<ScopeChange & ApiError>(t.baseUrl, "POST", `/scope-changes/${scopeChangeId}/decision`, {
    token,
    body: { decision, ...(note !== undefined ? { note } : {}) },
  });

/** Feedback de mudança de escopo (a tarefa vai a `needs_info`). */
export async function scopeChanged(t: TestApp, f: SpecFixture, key: string): Promise<Feedback> {
  t.workflowQueue.conflictResult = verdict({ scopeChange: SCOPE });
  const res = await ok(send(t, f, key, "não precisa mandar e-mail de confirmação"), 201);
  t.workflowQueue.conflictResult = verdict();
  return res;
}

/** Eventos de um tipo da tarefa, do mais antigo ao mais novo. */
export async function issueEvents(t: TestApp, f: SpecFixture, eventType: string, issueId: string) {
  const rows = await t.db.withTenant(f.tenant.id, (tx) =>
    eventsRepo.listEventsByType(tx, eventType),
  );
  return rows.filter((row) => row.issueId === issueId);
}

/** Marca a DoR da tarefa (a entrada da 010 faz isso no worker). */
export const setDor = (
  t: TestApp,
  f: SpecFixture,
  issueId: string,
  dorResult: "passed" | "missing_fields",
) =>
  t.db.withTenant(f.tenant.id, (tx) =>
    issuesRepo.updateMirror(tx, issueId, {
      dorResult,
      dorMissingFields: dorResult === "passed" ? [] : ["Critérios de aceite"],
    }),
  );
