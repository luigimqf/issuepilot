import { describe, expect, it } from "vitest";
import {
  countedGateRuns,
  decideGateRound,
  GATE_AGENTS,
  gateRunsOfRound,
  pendingGates,
  validateGateRun,
  type GateAgent,
  type GateFindingRecord,
  type GateResult,
  type GateRunRecord,
} from "../src/index.js";

const run = (
  agent: GateAgent,
  result: GateResult = "passed",
  over: Partial<GateRunRecord> = {},
): GateRunRecord => ({ agent, result, cycle: 1, iteration: 1, commitSha: "aaa", ...over });

const round = (results: Partial<Record<GateAgent, GateResult>> = {}, over = {}) =>
  GATE_AGENTS.map((agent) => run(agent, results[agent] ?? "passed", over));

const decide = (runs: GateRunRecord[], iteration = 1, limit = 3) =>
  decideGateRound({ runs, cycle: 1, iteration, limit });

describe("decisão da iteração (ADR-0017)", () => {
  it("espera os quatro gates", () => {
    expect(decide([])).toEqual({ decided: false, pending: [...GATE_AGENTS] });
    expect(decide([run("test_runner", "failed")])).toEqual({
      decided: false,
      pending: ["code_reviewer", "security_auditor", "acceptance_verifier"],
    });
  });

  it("todos passaram → impl_review", () => {
    expect(decide(round())).toEqual({ decided: true, to: "impl_review", reason: "passed" });
  });

  it("falha abaixo do limite → implementing; no limite → escalated", () => {
    const failed = { test_runner: "failed" } as const;
    expect(decide(round(failed))).toEqual({ decided: true, to: "implementing", reason: "failed" });
    expect(decide(round(failed, { iteration: 3 }), 3)).toEqual({
      decided: true,
      to: "escalated",
      reason: "limit_reached",
    });
    expect(decide(round(failed), 1, 1)).toMatchObject({ to: "escalated" });
    // O limite do tenant baixou no meio do ciclo: a iteração já passou dele.
    expect(decide(round(failed, { iteration: 3 }), 3, 2)).toMatchObject({
      to: "escalated",
      reason: "limit_reached",
    });
  });

  it("error escala na hora e prevalece sobre failed", () => {
    expect(decide(round({ security_auditor: "error" }))).toEqual({
      decided: true,
      to: "escalated",
      reason: "gate_error",
    });
    expect(decide(round({ security_auditor: "error", test_runner: "failed" }))).toMatchObject({
      reason: "gate_error",
    });
  });

  it("só contam os resultados do commit mais recente, da iteração e do ciclo atuais", () => {
    const old = [run("test_runner"), run("code_reviewer", "error")];
    const runs = [...old, run("test_runner", "passed", { commitSha: "bbb" })];
    expect(gateRunsOfRound(runs, { cycle: 1, iteration: 1 })).toEqual([runs[2]]);
    expect(pendingGates(runs, { cycle: 1, iteration: 1 })).toEqual([
      "code_reviewer",
      "security_auditor",
      "acceptance_verifier",
    ]);
    const others = [...round({}, { cycle: 0 }), ...round({}, { iteration: 2 })];
    expect(decide(others)).toMatchObject({ decided: false, pending: [...GATE_AGENTS] });
  });
});

describe("resultados que contaram", () => {
  it("em cada iteração, só os do commit mais recente dela", () => {
    const stale = run("test_runner", "failed");
    const first = round({ code_reviewer: "failed" }, { commitSha: "bbb" });
    const second = round({}, { iteration: 2, commitSha: "ccc" });
    expect(countedGateRuns([stale, ...first, ...second])).toEqual([...first, ...second]);
    expect(countedGateRuns([])).toEqual([]);
  });
});

describe("consistência do resultado", () => {
  const CRITERIA = ["AC-1", "AC-2"];
  const item = (
    acceptanceCriterion: string,
    evidence: string | null = "pix.test.ts:1",
  ): GateFindingRecord => ({ severity: "info", message: "x", acceptanceCriterion, evidence });
  const validate = (agent: GateAgent, result: GateResult, findings: GateFindingRecord[]) =>
    validateGateRun({ agent, result, findings }, CRITERIA);

  it.each(["code_reviewer", "security_auditor"] as const)(
    "%s: passed não admite achado critical; os outros vão para o relatório",
    (agent) => {
      const critical = [{ severity: "critical" as const, message: "x" }];
      expect(validate(agent, "passed", critical)).toEqual([
        "Um resultado aprovado não pode ter achado crítico.",
      ]);
      expect(validate(agent, "failed", critical)).toEqual([]);
      expect(validate(agent, "passed", [{ severity: "major", message: "x" }])).toEqual([]);
    },
  );

  it("test_runner: nada a conferir", () => {
    expect(validate("test_runner", "failed", [])).toEqual([]);
  });

  it("acceptance_verifier: um item por critério, e sem evidência só com failed", () => {
    expect(
      validate(
        "acceptance_verifier",
        "passed",
        CRITERIA.map((c) => item(c)),
      ),
    ).toEqual([]);
    expect(validate("acceptance_verifier", "passed", [item("AC-1")])).toEqual([
      "Falta o item do critério AC-2.",
    ]);
    expect(
      validate("acceptance_verifier", "passed", [item("AC-1"), item("AC-2"), item("AC-2")]),
    ).toEqual(["O critério AC-2 aparece mais de uma vez."]);
    expect(
      validate("acceptance_verifier", "passed", [item("AC-1"), item("AC-2"), item("AC-9")]),
    ).toEqual(["O critério AC-9 não existe na spec."]);
    for (const evidence of [null, "  "]) {
      const findings = [item("AC-1"), item("AC-2", evidence)];
      expect(validate("acceptance_verifier", "passed", findings)).toEqual([
        "O critério AC-2 está sem evidência: o resultado precisa ser failed.",
      ]);
      expect(validate("acceptance_verifier", "failed", findings)).toEqual([]);
    }
    // Sem conseguir rodar, não há o que mapear.
    expect(validate("acceptance_verifier", "error", [])).toEqual([]);
  });
});
