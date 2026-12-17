// Textos da implementação e dos quality gates × a tabela "Textos da interface" da spec 013.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  escalationComment,
  GATE_MESSAGES,
  executedTaskLines,
  gateReportLines,
  gateRunSummary,
  isValidBranchName,
  type GateRun,
} from "../src/index.js";

const SPEC = resolve(
  import.meta.dirname,
  "../../../specs/features/013-implementacao-gates/spec.md",
);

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

const M = GATE_MESSAGES;

const run = (over: Partial<GateRun>): GateRun => ({
  id: "018f4e7a-0000-7000-8000-000000000001",
  specVersion: 1,
  cycle: 1,
  iteration: 1,
  agent: "test_runner",
  result: "passed",
  blocking: true,
  summary: "120 testes passaram.",
  findings: [],
  commitSha: "a".repeat(40),
  startedAt: "2026-12-16T12:00:00.000Z",
  finishedAt: "2026-12-16T12:01:00.000Z",
  createdAt: "2026-12-16T12:01:00.000Z",
  ...over,
});

describe("textos × tabela da spec 013", () => {
  it("implementação", () => {
    const branch = "feat/PAG-42-pix";
    expect(M.started(3, branch)).toBe(fill(specText("Início"), { n: "3", branch }));
    expect(M.taskDone("T-1", "abc1234")).toBe(
      fill(specText("Tarefa concluída"), { code: "T-1", commit: "abc1234" }),
    );
    expect(M.taskReverted("T-2", "abc1234")).toBe(
      fill(specText("Tarefa revertida"), { code: "T-2", commit: "abc1234" }),
    );
    expect(M.taskNotChangeable("T-2", "invalidated")).toBe(
      fill(specText("Tarefa em outro status"), { code: "T-2", status: "invalidated" }),
    );
    expect(M.wrongState).toBe(specText("Estado errado"));
    expect(M.otherRepository(2, "PAG-42", "acme/payments")).toBe(
      fill(specText("Outro repositório (P7)"), { n: "2", key: "PAG-42", repositório: "acme/payments" }),
    );
    expect(M.dirtyOnStart(["a.ts", "b.ts"])).toBe(
      fill(specText("Mudanças sem commit no início"), { arquivos: "a.ts, b.ts" }),
    );
    expect(M.invalidBranch("main", "PAG-42")).toBe(
      fill(specText("Branch inválida"), { branch: "main", key: "PAG-42" }),
    );
    expect(M.pendingDelta(["T-1", "T-4"])).toBe(
      fill(specText("Delta pendente"), { códigos: "T-1, T-4" }),
    );
  });

  it("quality gates", () => {
    expect(M.running(2, 3)).toBe(fill(specText("Gates rodando"), { i: "2", limite: "3" }));
    expect(M.resuming(2, 3)).toBe(fill(specText("Retomada (P4)"), { i: "2", limite: "3" }));
    expect(M.dirtyOnGates(["a.ts"])).toBe(
      fill(specText("Mudanças sem commit nos gates"), { arquivos: "a.ts" }),
    );
    expect(M.readyForReview("PAG-42")).toBe(fill(specText("Pronto para CP2"), { key: "PAG-42" }));
    expect(M.gatePassed("test_runner")).toBe(fill(specText("Gate passou"), { gate: "test-runner" }));
    expect(M.alreadyRecorded("code_reviewer")).toBe(
      fill(specText("Gate repetido"), { gate: "code-reviewer" }),
    );
    // O ponto final do resumo não se repete no meio da frase.
    expect(M.gateFailed("test_runner", "2 testes falharam.", 2, 3)).toBe(
      fill(specText("Gate falhou"), {
        gate: "test-runner",
        resumo: "2 testes falharam",
        i: "2",
        limite: "3",
      }),
    );
    expect(M.escalated(3, "PAG-42")).toBe(
      fill(specText("Escalada"), { limite: "3", key: "PAG-42" }),
    );
    expect(M.escalatedByError("security_auditor", "Falta o gitleaks.", "PAG-42")).toBe(
      fill(specText("Escalada por erro (P3)"), {
        gate: "security-auditor",
        resumo: "Falta o gitleaks",
        key: "PAG-42",
      }),
    );
    const secret = { commit: "abc1234", tipo: "GitHub" };
    expect(M.secretFound("abc1234", "GitHub")).toBe(fill(specText("Segredo (P10)"), secret));
    expect(M.possibleSecret("abc1234", "GitHub")).toBe(
      fill(specText("Possível segredo (P10)"), secret),
    );
    const files = ["pom.xml", "app/build.gradle"];
    const arquivos = "pom.xml, app/build.gradle";
    expect(M.dependenciesChecked(files)).toBe(
      fill(specText("Dependências verificadas (P10)"), { arquivos }),
    );
    expect(M.dependenciesUnchanged).toBe(specText("Dependências sem mudança (P10)"));
    expect(M.dependenciesNotChecked(files, "https://exemplo.test")).toBe(
      fill(specText("Dependências não verificadas (P10)"), {
        arquivos,
        link: "https://exemplo.test",
      }),
    );
    expect(M.vulnerabilityBaseUnavailable).toBe(
      specText("Base de vulnerabilidades fora (P10)"),
    );
    expect(M.preexistingVulnerability("lodash", "4.17.20", "GHSA-1")).toBe(
      fill(specText("Vulnerabilidade antiga"), { pacote: "lodash", versão: "4.17.20", id: "GHSA-1" }),
    );
    expect(M.introducedVulnerability("lodash", "4.17.20", "GHSA-1", "severidade alta")).toBe(
      fill(specText("Vulnerabilidade nova (P6)"), {
        pacote: "lodash",
        versão: "4.17.20",
        id: "GHSA-1",
        severidade: "severidade alta",
      }),
    );
    expect(M.gatesClosed("PAG-42", "implementing")).toBe(
      fill(specText("Gates fechados"), { key: "PAG-42", estado: "implementing" }),
    );
    expect(M.wrongBranch("feat/PAG-42-pix")).toBe(
      fill(specText("Outra branch aberta"), { branch: "feat/PAG-42-pix" }),
    );
    expect(M.checkpoint2Unavailable).toBe(specText("`approve` em `impl_review` (P5)"));
  });

  it("tarefas executadas no relatório: as concluídas e as revertidas, com o commit", () => {
    const task = (code: string, over: object) => ({
      code,
      description: `Implementar ${code}`,
      coversAcceptanceCriteria: ["AC-1"],
      expectedTests: null,
      status: "pending" as const,
      introducedInVersion: 1,
      invalidatedInVersion: null,
      completedAt: null,
      completedCommitSha: null,
      revertedAt: null,
      revertedCommitSha: null,
      ...over,
    });
    const at = "2026-12-16T12:00:00.000Z";
    const done = { completedAt: at, completedCommitSha: "a".repeat(40) };
    const invalidated = { ...done, status: "invalidated" as const };
    const values = { commit: "aaaaaaa", descrição: "Implementar T-1", code: "T-1" };
    expect(
      executedTaskLines([
        task("T-1", { ...done, status: "done" }),
        task("T-2", { ...invalidated, revertedAt: at, revertedCommitSha: "b".repeat(40) }),
        // Por reverter, pendente e invalidada sem ter sido feita: nada foi executado nelas que ainda valha.
        task("T-3", invalidated),
        task("T-4", {}),
        task("T-5", { status: "invalidated" }),
      ]),
    ).toEqual([
      fill(specText("Tarefas executadas (relatório)"), values),
      fill(specText("Reversões (relatório)"), {
        code: "T-2",
        commit: "bbbbbbb",
        descrição: "Implementar T-2",
      }),
    ]);
  });

  it("nome de branch: as regras do git check-ref-format", () => {
    for (const name of ["feat/PAG-42-pix", "PAG-42", "ana/ação_PAG-42", "a.b/c@d"]) {
      expect(isValidBranchName(name), name).toBe(true);
    }
    for (const name of [
      ...["", "-PAG-42", "@", "a b", "a..b", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", "a@{1}"],
      ...["/a", "a/", "a//b", "a.", ".a", "a/.b", "a.lock", "a.lock/b", "a\u0007", "a\u007f", "a\nb"],
    ]) {
      expect(isValidBranchName(name), JSON.stringify(name)).toBe(false);
    }
  });

  it("hook", () => {
    expect(M.pushBlocked(2)).toBe(fill(specText("Push bloqueado"), { i: "2" }));
    expect(M.pushUnverified("PAG-42")).toBe(
      fill(specText("Push sem resposta do servidor"), { key: "PAG-42" }),
    );
  });

  it("linha do relatório: um resultado por linha, com os achados e cada AC com a evidência", () => {
    const failed = run({ result: "failed", summary: "2 testes falharam" });
    expect(gateReportLines([failed])).toEqual([
      fill(specText("Linha do relatório (comentário e status)"), {
        i: "1",
        gate: "test-runner",
        resultado: "falhou",
        resumo: "2 testes falharam",
      }),
    ]);
    expect(
      gateReportLines([
        run({
          agent: "code_reviewer",
          summary: "Sem problemas graves.",
          findings: [{ severity: "minor", message: "Nome pouco claro.", file: "src/pix.ts", line: 12 }],
        }),
        run({
          agent: "acceptance_verifier",
          result: "failed",
          summary: "Um critério sem evidência.",
          findings: [
            { severity: "info", message: "Coberto.", acceptanceCriterion: "AC-1", evidence: "pix.test.ts:10" },
            { severity: "critical", message: "Sem teste.", acceptanceCriterion: "AC-3", evidence: null },
          ],
        }),
      ]),
    ).toEqual([
      "Iteração 1, code-reviewer: passou. Sem problemas graves.",
      "  [minor] src/pix.ts:12 Nome pouco claro.",
      "Iteração 1, acceptance-verifier: falhou. AC-3 sem evidência",
      "  AC-1: pix.test.ts:10",
      "  AC-3 sem evidência",
    ]);
  });

  it("resumo do acceptance-verifier que falhou cita os critérios sem evidência", () => {
    const findings = [
      { severity: "critical" as const, message: "x", acceptanceCriterion: "AC-3", evidence: null },
      { severity: "critical" as const, message: "x", acceptanceCriterion: "AC-4", evidence: " " },
    ];
    expect(
      gateRunSummary({ agent: "acceptance_verifier", result: "failed", summary: "Falhou.", findings }),
    ).toBe("AC-3 sem evidência, AC-4 sem evidência");
    expect(
      gateRunSummary({ agent: "acceptance_verifier", result: "error", summary: "Não rodou.", findings }),
    ).toBe("Não rodou.");
  });

  it("comentário da escalada: o motivo e uma linha por gate que não passou, com resumo curto", () => {
    const runs = [
      run({ result: "failed", summary: "Falhou na primeira." }),
      run({ agent: "code_reviewer" }),
      run({ iteration: 2, agent: "security_auditor", result: "failed", summary: "x".repeat(900) }),
    ];
    const lines = escalationComment({ reason: "limit_reached", limit: 2, dev: "Ana", runs }).split("\n");
    expect(lines[0]).toBe(
      fill(specText("Comentário no Jira, limite"), { limite: "2", dev: "Ana" }),
    );
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe("Iteração 1, test-runner: falhou. Falhou na primeira.");
    expect(lines[2]!.length).toBeLessThan(400);

    const error = escalationComment({
      reason: "gate_error",
      limit: 3,
      dev: "Ana",
      runs: [run({ agent: "security_auditor", result: "error", summary: "Falta o gitleaks." })],
    });
    expect(error).toBe(
      [
        fill(specText("Comentário no Jira, erro"), { gate: "security-auditor", dev: "Ana" }),
        "Iteração 1, security-auditor: erro. Falta o gitleaks.",
      ].join("\n"),
    );
  });
});
