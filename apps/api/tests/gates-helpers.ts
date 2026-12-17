// Preparação comum dos testes da feature 013 (implementação e quality gates).
import type { GateAgent, GateRun, GateRunRecorded, Issue, PlanTask } from "@issue-pilot/contracts";
import { GATE_AGENTS } from "@issue-pilot/contracts";
import type { IssueRow } from "@issue-pilot/db";
import { call, findIssue, issueCliToken, type TestApp } from "./helpers.js";
import { ok, reviewed, type SpecFixture } from "./spec-helpers.js";

export type ApiError = { code?: string; message?: string };
export const COMMIT = "a".repeat(40);
export const OTHER_COMMIT = "b".repeat(40);
export const branchOf = (key: string) => `feat/${key}-pix`;

/** Token de CLI do dev (um por fixture): o header do agente só vale com ele. */
const tokens = new WeakMap<SpecFixture, Promise<string>>();
export function cliTokenOf(t: TestApp, f: SpecFixture): Promise<string> {
  const existing = tokens.get(f);
  if (existing) return existing;
  const issued = issueCliToken(t.baseUrl, f.dev).then((cli) => cli.token);
  tokens.set(f, issued);
  return issued;
}

export const startImplementing = (
  t: TestApp,
  f: SpecFixture,
  key: string,
  over: Record<string, unknown> = {},
  token = f.dev,
) =>
  call<Issue & ApiError & { checks?: unknown[] }>(t.baseUrl, "POST", `/issues/${key}/transitions`, {
    token,
    body: {
      to: "implementing",
      repositoryId: f.repositoryId,
      branchName: branchOf(key),
      ...over,
    },
  });

/** Tarefa em `spec_approved` com a v1 (T-1 e T-2; AC-1 e AC-2). */
export async function approved(t: TestApp, f: SpecFixture): Promise<IssueRow> {
  const issue = await reviewed(t, f);
  await ok(
    call(t.baseUrl, "POST", `/issues/${issue.externalKey}/approvals`, {
      token: f.dev,
      body: { checkpoint: "plan", specVersion: 1 },
    }),
  );
  return (await findIssue(t.db, f.tenant.id, issue.id))!;
}

export async function implementing(t: TestApp, f: SpecFixture): Promise<IssueRow> {
  const issue = await approved(t, f);
  await ok(startImplementing(t, f, issue.externalKey));
  return (await findIssue(t.db, f.tenant.id, issue.id))!;
}

export async function markTask(
  t: TestApp,
  f: SpecFixture,
  key: string,
  code: string,
  body: Record<string, unknown> = { status: "done", commitSha: COMMIT },
  options: { token?: string; agent?: string } = {},
) {
  return call<PlanTask & ApiError>(t.baseUrl, "PATCH", `/issues/${key}/plan-tasks/${code}`, {
    token: options.token ?? (await cliTokenOf(t, f)),
    body,
    headers: { "X-Issue-Pilot-Agent": options.agent ?? "implementer" },
  });
}

/** `implementing → quality_check`, como o `implementer`. */
export async function openGates(t: TestApp, f: SpecFixture, key: string) {
  return call<Issue & ApiError>(t.baseUrl, "POST", `/issues/${key}/transitions`, {
    token: await cliTokenOf(t, f),
    body: { to: "quality_check" },
    headers: { "X-Issue-Pilot-Agent": "implementer" },
  });
}

/** Tarefa implementada, com a iteração 1 dos gates aberta. */
export async function inGates(t: TestApp, f: SpecFixture): Promise<IssueRow> {
  const issue = await implementing(t, f);
  for (const code of ["T-1", "T-2"]) await ok(markTask(t, f, issue.externalKey, code));
  await ok(openGates(t, f, issue.externalKey));
  return (await findIssue(t.db, f.tenant.id, issue.id))!;
}

export const coverage = (missing: string[] = []) =>
  ["AC-1", "AC-2"].map((code) => ({
    severity: missing.includes(code) ? "critical" : "info",
    message: "Verificado.",
    acceptanceCriterion: code,
    evidence: missing.includes(code) ? null : "pix.test.ts:10",
  }));

export const gateBody = (agent: GateAgent, over: Record<string, unknown> = {}) => ({
  specVersion: 1,
  iteration: 1,
  agent,
  result: "passed",
  summary: `Resumo de ${agent}.`,
  findings: agent === "acceptance_verifier" ? coverage() : [],
  commitSha: COMMIT,
  startedAt: "2026-12-16T12:00:00.000Z",
  finishedAt: "2026-12-16T12:01:00.000Z",
  ...over,
});

export async function record(
  t: TestApp,
  f: SpecFixture,
  key: string,
  agent: GateAgent,
  over: Record<string, unknown> = {},
  options: { token?: string } = {},
) {
  return call<GateRunRecorded & ApiError & { details?: unknown[] }>(
    t.baseUrl,
    "POST",
    `/issues/${key}/gate-runs`,
    {
      token: options.token ?? (await cliTokenOf(t, f)),
      body: gateBody(agent, over),
      headers: { "X-Issue-Pilot-Agent": agent.replaceAll("_", "-") },
    },
  );
}

/** Os quatro gates de uma iteração; devolve a tarefa depois do último. */
export async function recordAll(
  t: TestApp,
  f: SpecFixture,
  key: string,
  over: Partial<Record<GateAgent, Record<string, unknown>>> = {},
  common: Record<string, unknown> = {},
): Promise<Issue> {
  let last: GateRunRecorded | undefined;
  for (const agent of GATE_AGENTS) {
    last = await ok(record(t, f, key, agent, { ...common, ...over[agent] }), 201);
  }
  return last!.issue;
}

export const listRuns = (t: TestApp, f: SpecFixture, key: string, query = "", token = f.dev) =>
  call<{ data: GateRun[] } & ApiError>(t.baseUrl, "GET", `/issues/${key}/gate-runs${query}`, {
    token,
  });
