// Textos do PR, do checkpoint 3 e da revisão × a tabela "Textos da interface" da spec 014.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  feedbackStatusNotices,
  issueNextStep,
  PR_BODY_SECTIONS,
  PR_MESSAGES,
  pullRequestBody,
  pullRequestStatusNotices,
  type Feedback,
  type GateRun,
  type PullRequest,
} from "../src/index.js";

const SPEC = resolve(import.meta.dirname, "../../../specs/features/014-pr-revisao/spec.md");

/** Texto da linha da tabela cujo "Onde" é `where`. */
function specText(where: string): string {
  const text = readFileSync(SPEC, "utf8");
  const section = text.slice(text.indexOf("## Textos da interface"));
  const rows = section
    .slice(0, section.indexOf("## Decisões registradas"))
    .split(/\r?\n/)
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .filter((cells) => cells[1] === where);
  expect(rows.length, where).toBe(1);
  return rows[0]![2]!;
}

const fill = (template: string, values: Record<string, string>) =>
  Object.entries(values).reduce((text, [key, value]) => text.split(`{${key}}`).join(value), template);

const M = PR_MESSAGES;
const key = "PAG-42";
const url = "https://github.com/acme/payments/pull/7";
const login = "rita";

const pullRequest = (over: Partial<PullRequest> = {}): PullRequest => ({
  id: "018f4e7a-0000-7000-8000-000000000001",
  repositoryId: "018f4e7a-0000-7000-8000-000000000002",
  number: 7,
  url,
  state: "ready_for_review",
  headBranch: "feat/PAG-42-pix",
  baseBranch: "main",
  pendingReview: null,
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:00.000Z",
  ...over,
});

const reviewerFeedback = (over: Partial<Feedback>): Feedback =>
  ({
    id: "018f4e7a-0000-7000-8000-000000000003",
    checkpoint: "pull_request",
    source: "reviewer",
    author: null,
    reviewerLogin: login,
    reviewUrl: `${url}#pullrequestreview-1`,
    body: "logar o payload completo, com CPF",
    outcome: "accepted",
    conflicts: [],
    warningJustification: null,
    scopeChange: null,
    overrides: [],
    resultingSpecVersion: null,
    pendingApplication: false,
    createdAt: "2026-12-18T12:00:00.000Z",
    ...over,
  }) as Feedback;

describe("textos × tabela da spec 014", () => {
  it("abertura do PR e checkpoint 3", () => {
    expect(M.opened(url, key)).toBe(fill(specText("PR aberto"), { url, key }));
    expect(M.openFailed("o GitHub recusou a operação", key)).toBe(
      fill(specText("Falha"), { motivo: "o GitHub recusou a operação", key }),
    );
    expect(M.alreadyExists(url)).toBe(fill(specText("Já existe"), { url }));
    expect(M.readyForReview).toBe(specText("CP3"));
    expect(M.trackerComment(url)).toBe(fill(specText("Comentário no Jira"), { url }));
    expect(M.checkpoint2Approved(key)).toBe(
      fill(specText("CP2 aprovado, antes do PR (só o agente lê)"), { key }),
    );
    expect(M.approveFirst(key)).toBe(fill(specText("Abrir sem aprovar"), { key }));
    expect(M.readyFailed("o GitHub recusou a operação", key)).toBe(
      fill(specText("Falha no CP3"), { motivo: "o GitHub recusou a operação", key }),
    );
    expect(M.notInCheckpoint2).toBe(specText("/issue-pilot:pr fora do checkpoint 2"));
    expect(M.unevaluatedCommits).toBe(specText("Commits depois dos gates (P6)"));
    expect(M.feedbackNotApplied(key)).toBe(
      fill(specText("CP2 com feedback não aplicado (P7)"), { key }),
    );
    expect(M.showLine(url, "draft")).toBe(
      fill(specText("Linha do /issue-pilot:show"), { url, estado: "draft" }),
    );
  });

  it("motivos da falha", () => {
    const branch = "feat/PAG-42-pix";
    expect(M.reasons.wrongBranch(branch)).toBe(
      fill(specText("Motivo: outra branch aberta"), { branch }),
    );
    expect(M.reasons.wrongCommit("abc1234")).toBe(
      fill(specText("Motivo: commit diferente"), { sha: "abc1234" }),
    );
    expect(M.reasons.pushRejected).toBe(specText("Motivo: push recusado"));
    expect(M.reasons.remoteHeadMismatch).toBe(specText("Motivo: head no GitHub"));
    expect(M.reasons.providerRefused).toBe(specText("Motivo: GitHub"));
    expect(M.reasons.titleWithoutKey(key)).toBe(fill(specText("Motivo: título"), { key }));
  });

  it("avisos do pedido do revisor no status", () => {
    const ruleConflict = {
      source: "rule" as const,
      ruleVersionId: "018f4e7a-0000-7000-8000-000000000004",
      ruleTitle: "Nunca registrar dados pessoais em logs",
      ruleVersion: 3,
      document: null,
      severity: "blocker" as const,
      explanation: "O pedido registra CPF em log.",
    };
    const documentConflict = {
      source: "document" as const,
      ruleVersionId: null,
      ruleTitle: null,
      ruleVersion: null,
      document: {
        documentId: "018f4e7a-0000-7000-8000-000000000005",
        documentVersionId: "018f4e7a-0000-7000-8000-000000000006",
        title: "politica-lgpd.pdf",
        version: 2,
      },
      severity: "blocker" as const,
      explanation: "A política proíbe.",
    };
    const state = "implementing";
    expect(
      feedbackStatusNotices({
        key,
        state,
        latest: reviewerFeedback({
          outcome: "rejected_conflict",
          conflicts: [ruleConflict, documentConflict],
        }),
      }),
    ).toEqual([
      fill(specText("Pedido do revisor recusado"), {
        login,
        regra: "Nunca registrar dados pessoais em logs",
        n: "3",
      }),
      fill(specText("Pedido do revisor contraria documento (P3)"), {
        login,
        título: "politica-lgpd.pdf",
        n: "2",
      }),
    ]);
    expect(
      feedbackStatusNotices({
        key,
        state,
        latest: reviewerFeedback({
          outcome: "scope_change",
          affectedAcceptanceCriteria: ["AC-2", "AC-3"],
        }),
      }),
    ).toEqual([
      fill(specText("Pedido do revisor muda o escopo (P2)"), { login, ACs: "AC-2, AC-3" }),
    ]);
    expect(
      feedbackStatusNotices({
        key,
        state,
        latest: reviewerFeedback({ outcome: "accepted", pendingApplication: true }),
      }),
    ).toEqual([fill(specText("Gates sem o delta do revisor (P1)"), { login, key })]);
    // Aplicado, ou com a tarefa de volta à revisão depois das correções: nada a avisar.
    expect(
      feedbackStatusNotices({
        key,
        state,
        latest: reviewerFeedback({ outcome: "accepted", resultingSpecVersion: 3 }),
      }),
    ).toEqual([]);
    expect(
      feedbackStatusNotices({
        key,
        state: "in_code_review",
        pullRequestState: "ready_for_review",
        latest: reviewerFeedback({ outcome: "rejected_conflict", conflicts: [ruleConflict] }),
      }),
    ).toEqual([]);
  });

  it("em in_code_review, os avisos do pedido do revisor aparecem até o dev agir (2026-12-19)", () => {
    const state = "in_code_review";
    const ruleConflict = {
      source: "rule" as const,
      ruleVersionId: "018f4e7a-0000-7000-8000-000000000004",
      ruleTitle: "Nunca registrar dados pessoais em logs",
      ruleVersion: 3,
      document: null,
      severity: "blocker" as const,
      explanation: "O pedido registra CPF em log.",
    };
    // O aceito espera o delta, com o PR em qualquer estado (outro revisor pode ter aprovado).
    expect(
      feedbackStatusNotices({
        key,
        state,
        pullRequestState: "approved",
        latest: reviewerFeedback({ outcome: "accepted", pendingApplication: true }),
      }),
    ).toEqual([M.reviewerDeltaPending(login, key)]);
    // O recusado e o de mudança de escopo, só com as mudanças ainda pedidas no PR.
    expect(
      feedbackStatusNotices({
        key,
        state,
        pullRequestState: "changes_requested",
        latest: reviewerFeedback({ outcome: "rejected_conflict", conflicts: [ruleConflict] }),
      }),
    ).toEqual([M.reviewerRuleConflict(login, "Nunca registrar dados pessoais em logs", 3)]);
    expect(
      feedbackStatusNotices({
        key,
        state,
        pullRequestState: "changes_requested",
        latest: reviewerFeedback({ outcome: "scope_change", affectedAcceptanceCriteria: ["AC-2"] }),
      }),
    ).toEqual([M.reviewerScopeChange(login, ["AC-2"])]);
    expect(
      feedbackStatusNotices({
        key,
        state,
        pullRequestState: "approved",
        latest: reviewerFeedback({ outcome: "scope_change", affectedAcceptanceCriteria: ["AC-2"] }),
      }),
    ).toEqual([]);
  });

  it("próximo passo de in_code_review com mudanças pedidas, e a recusa do dev sem elas", () => {
    const issue = { key, state: "in_code_review", type: "feature" } as const;
    expect(
      issueNextStep(issue, { pullRequestUrl: url, pullRequestChangesRequested: true }),
    ).toBe(fill(specText("Próximo passo de in_code_review com mudanças pedidas"), { url, key }));
    expect(issueNextStep(issue, { pullRequestUrl: url })).toBe(`Aguarde a revisão do PR ${url}.`);
    expect(M.noChangesRequested(key)).toBe(
      fill(specText("/issue-pilot:dev em in_code_review sem mudanças pedidas"), { key }),
    );
  });

  it("avisos do PR no status", () => {
    const reviewUrl = `${url}#pullrequestreview-2`;
    expect(
      pullRequestStatusNotices({
        state: "implementing",
        pullRequest: pullRequest({
          state: "changes_requested",
          pendingReview: { login, url: reviewUrl },
        }),
      }),
    ).toEqual([fill(specText("Revisão fora de in_code_review (P5)"), { login, url: reviewUrl })]);
    expect(
      pullRequestStatusNotices({
        state: "pr_draft",
        pullRequest: pullRequest({ state: "closed" }),
      }),
    ).toEqual([fill(specText("PR fechado fora de in_code_review (P4)"), { url })]);
    // Em `escalated`, o próximo passo já diz que o PR foi fechado.
    expect(
      pullRequestStatusNotices({
        state: "escalated",
        pullRequest: pullRequest({ state: "closed" }),
      }),
    ).toEqual([]);
    expect(pullRequestStatusNotices({ state: "in_code_review", pullRequest: null })).toEqual([]);
    expect(
      pullRequestStatusNotices({ state: "in_code_review", pullRequest: pullRequest() }),
    ).toEqual([]);
  });

  it("próximo passo de escalated com o PR fechado", () => {
    const issue = { key, state: "escalated", type: "feature" } as const;
    expect(issueNextStep(issue, { pullRequestUrl: url, pullRequestClosed: true })).toBe(
      fill(specText("Próximo passo de escalated com o PR fechado"), { key }),
    );
    expect(issueNextStep(issue, { pullRequestUrl: url })).toBe(
      `Veja o relatório dos gates e rode /issue-pilot:dev --id ${key}.`,
    );
  });
});

const run = (over: Partial<GateRun>): GateRun => ({
  id: "018f4e7a-0000-7000-8000-000000000001",
  specVersion: 2,
  cycle: 1,
  iteration: 1,
  agent: "test_runner",
  result: "passed",
  blocking: true,
  summary: "120 testes passaram.",
  findings: [],
  commitSha: "a".repeat(40),
  startedAt: "2026-12-18T12:00:00.000Z",
  finishedAt: "2026-12-18T12:01:00.000Z",
  createdAt: "2026-12-18T12:01:00.000Z",
  ...over,
});

describe("descrição do PR", () => {
  const body = pullRequestBody({
    summary: "  Paga boletos por Pix.\n",
    issueKey: key,
    issueTitle: "Pagar boleto por Pix",
    issueUrl: "https://acme.atlassian.net/browse/PAG-42",
    specVersion: 2,
    acceptanceCriteria: [
      { code: "AC-1", text: "Paga com saldo." },
      { code: "AC-2", text: "Recusa sem saldo." },
    ],
    gateRuns: [
      run({}),
      run({
        agent: "acceptance_verifier",
        summary: "Todos cobertos.",
        findings: [
          { severity: "info", message: "ok", acceptanceCriterion: "AC-1", evidence: "pix.test.ts:10" },
        ],
      }),
    ],
  });

  it("tem as quatro seções, na ordem", () => {
    const titles = body.split("\n").filter((line) => line.startsWith("## "));
    expect(titles).toEqual(PR_BODY_SECTIONS.map((title) => `## ${title}`));
  });

  it("traz o resumo, cada AC com a evidência, os gates e o link da tarefa", () => {
    expect(body).toContain("Paga boletos por Pix.");
    expect(body).toContain("- [x] AC-1: Paga com saldo. Evidência: pix.test.ts:10");
    expect(body).toContain("- [ ] AC-2: Recusa sem saldo. Sem evidência registrada.");
    expect(body).toContain("Iteração 1, test-runner: passou. 120 testes passaram.");
    expect(body).toContain("Commit avaliado: aaaaaaa");
    expect(body).toContain("[PAG-42: Pagar boleto por Pix](https://acme.atlassian.net/browse/PAG-42)");
    expect(body).toContain("Spec v2 em `.issue-pilot/specs/PAG-42/`");
  });
});
