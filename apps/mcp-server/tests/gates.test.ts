// `start_quality_gates`, `record_gate_result`, e o que os gates mudam no status e no approve (feature 013).
import { GATE_MESSAGES } from "@issue-pilot/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiError,
  BRANCH,
  disposeAll,
  type HarnessOptions,
  KEY,
  pipelineHarness,
  planTask,
} from "./pipeline-harness.js";

// Git de verdade a cada teste: com a máquina ocupada (`pnpm test` roda os pacotes em paralelo), 5 s não bastam.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

afterEach(disposeAll);

const DONE = { status: "done" as const, completedAt: "2026-12-16T12:00:00.000Z" };
const GATES = ["test-runner", "code-reviewer", "security-auditor", "acceptance-verifier"];
const refusal = (text: string) => ({ text, isError: true });

/** Tarefa implementada na branch, com tudo no commit e os gates ainda fechados. */
async function implemented(options: HarnessOptions = {}) {
  const h = await pipelineHarness({
    state: "implementing",
    branchName: BRANCH,
    tasks: [planTask("T-1", DONE)],
    ...options,
  });
  h.git("switch", "--quiet", "-c", BRANCH);
  h.write("src/pix.ts", "pix\n");
  return { h, commit: h.commit("feat: pix") };
}

async function inGates(options: HarnessOptions = {}) {
  const { h, commit } = await implemented(options);
  const opened = await h.call("start_quality_gates");
  expect(opened.isError, opened.text).toBe(false);
  return { h, commit, opened };
}

type Harness = Awaited<ReturnType<typeof pipelineHarness>>;
const record = (h: Harness, gate: string, over: Record<string, unknown> = {}) =>
  h.call("record_gate_result", {
    gate,
    result: "passed",
    summary: "Certo.",
    findings: [],
    ...over,
  });

describe("start_quality_gates", () => {
  it("abre a iteração e devolve commit, base, comandos e os quatro gates", async () => {
    const { h, commit, opened } = await inGates();
    expect(opened.text).toContain(GATE_MESSAGES.running(1, 3));
    for (const text of [
      `Commit avaliado: ${commit}`,
      `Base da comparação: ${h.base}`,
      "Comando de teste: pnpm test",
      `Gates a rodar: ${GATES.join(", ")}`,
    ]) {
      expect(opened.text).toContain(text);
    }
    expect(h.sent("POST", "/transitions")[0]).toMatchObject({
      agent: "implementer",
      body: { to: "quality_check" },
    });
    // Sem reler a tarefa no Jira: com ele fora do ar, os gates ainda rodam.
    expect(h.sent("GET", "/context")).toEqual([]);
  });

  it("mudança sem commit ou outra branch aberta: recusa antes da transição", async () => {
    const { h } = await implemented();
    h.write("src/solto.ts", "x\n");
    expect(await h.call("start_quality_gates")).toEqual(
      refusal(GATE_MESSAGES.dirtyOnGates(["src/solto.ts"])),
    );
    h.git("clean", "--quiet", "--force", "src/solto.ts");
    h.git("switch", "--quiet", "main");
    expect(await h.call("start_quality_gates")).toEqual(refusal(GATE_MESSAGES.wrongBranch(BRANCH)));
    expect(h.sent("POST", "/transitions")).toEqual([]);
  });

  it("retoma em quality_check: só os que faltam; com commit novo, os quatro de novo (P4)", async () => {
    const { h } = await inGates();
    await record(h, "test-runner");
    await record(h, "code-reviewer");
    const resumed = await h.call("start_quality_gates");
    expect(resumed.text).toContain(GATE_MESSAGES.resuming(1, 3));
    expect(resumed.text).toContain("Gates a rodar: security-auditor, acceptance-verifier");
    h.write("src/pix.ts", "pix 2\n");
    h.commit("fix: pix");
    expect((await h.call("start_quality_gates")).text).toContain(
      `Gates a rodar: ${GATES.join(", ")}`,
    );
    expect(h.sent("POST", "/transitions")).toHaveLength(1);
  });

  it("fora da implementação: o texto do estado errado", async () => {
    const { h } = await implemented({ state: "spec_review" });
    expect(await h.call("start_quality_gates")).toEqual(refusal(GATE_MESSAGES.wrongState));
  });
});

describe("record_gate_result", () => {
  it("manda commit, iteração e versão lidos por ela, com o gate como agente", async () => {
    const { h, commit } = await inGates();
    const result = await record(h, "test-runner");
    expect(result).toEqual({ text: GATE_MESSAGES.gatePassed("test_runner"), isError: false });
    expect(h.sent("POST", "/gate-runs")[0]).toMatchObject({
      agent: "test-runner",
      body: {
        agent: "test_runner",
        result: "passed",
        specVersion: 1,
        iteration: 1,
        commitSha: commit,
        startedAt: expect.stringMatching(/Z$/),
        finishedAt: expect.stringMatching(/Z$/),
      },
    });
  });

  it("o gate que mexeu nos arquivos não é registrado", async () => {
    const { h } = await inGates();
    h.write("src/pix.ts", "alterado pelo gate\n");
    expect(await record(h, "test-runner")).toEqual(
      refusal(GATE_MESSAGES.dirtyOnGates(["src/pix.ts"])),
    );
    expect(h.sent("POST", "/gate-runs")).toEqual([]);
  });

  it("quarto resultado: pronto para o checkpoint 2", async () => {
    const { h } = await inGates();
    for (const gate of GATES.slice(0, 3)) await record(h, gate);
    expect((await record(h, GATES[3]!)).text).toContain(GATE_MESSAGES.readyForReview(KEY));
  });

  it("falha: o resultado na hora e, com o quarto, o texto de cada gate que falhou", async () => {
    const { h } = await inGates();
    const first = await record(h, "test-runner", {
      result: "failed",
      summary: "2 testes falharam.",
    });
    expect(first.isError).toBe(false);
    expect(first.text).toContain("Iteração 1, test-runner: falhou. 2 testes falharam.");
    expect(first.text).not.toContain("Corrigindo");
    await record(h, "code-reviewer");
    await record(h, "security-auditor");
    const last = await record(h, "acceptance-verifier", {
      result: "failed",
      summary: "x",
      findings: [
        { severity: "critical", message: "x", acceptanceCriterion: "AC-2", evidence: null },
      ],
    });
    expect(last.text).toContain(GATE_MESSAGES.gateFailed("test_runner", "2 testes falharam", 2, 3));
    expect(last.text).toContain(
      GATE_MESSAGES.gateFailed("acceptance_verifier", "AC-2 sem evidência", 2, 3),
    );
    expect(last.text).toContain("Estado: implementing");
  });

  it("escalada por limite e por erro", async () => {
    const limit = await inGates({ gateIteration: 2 });
    for (const gate of GATES.slice(0, 3)) await record(limit.h, gate);
    const last = await record(limit.h, GATES[3]!, { result: "failed", summary: "Falhou." });
    expect(last.text).toContain(GATE_MESSAGES.escalated(3, KEY));

    const error = await inGates();
    for (const gate of GATES.slice(0, 3)) {
      await record(
        error.h,
        gate,
        gate === "security-auditor" ? { result: "error", summary: "Instale o gitleaks." } : {},
      );
    }
    expect((await record(error.h, GATES[3]!)).text).toContain(
      GATE_MESSAGES.escalatedByError("security_auditor", "Instale o gitleaks", KEY),
    );
  });

  it("resposta que se perdeu: confere no servidor antes de dar erro", async () => {
    let lose = true;
    const { h } = await inGates({
      intercept: (seen) => {
        if (seen.method !== "POST" || !seen.path.endsWith("/gate-runs") || !lose) return undefined;
        lose = false;
        return "network_error";
      },
    });
    expect(await record(h, "test-runner")).toEqual({
      text: GATE_MESSAGES.gatePassed("test_runner"),
      isError: false,
    });
  });

  it("repetido sem registro igual, ou recusado por contradição: o texto do servidor", async () => {
    const refuse = (status: number, code: string, message: string): HarnessOptions => ({
      intercept: (seen) =>
        seen.method === "POST" && seen.path.endsWith("/gate-runs")
          ? apiError(status, code, message)
          : undefined,
    });
    const repeated = GATE_MESSAGES.alreadyRecorded("test_runner");
    const first = await inGates(refuse(409, "CONFLICT", repeated));
    expect(await record(first.h, "test-runner")).toEqual(refusal(repeated));
    const contradiction = "Um resultado aprovado não pode ter achado crítico.";
    const second = await inGates(refuse(400, "VALIDATION_ERROR", contradiction));
    expect(await record(second.h, "code-reviewer")).toEqual(refusal(contradiction));
  });
});

describe("get_issue_status e approve_checkpoint com gates", () => {
  it("o status traz o relatório do ciclo num bloco de dados", async () => {
    const done = { ...DONE, completedCommitSha: "a".repeat(40) };
    const { h } = await inGates({ tasks: [planTask("T-1", done)] });
    await record(h, "code-reviewer", {
      summary: "Segue o CLAUDE.md.",
      findings: [{ severity: "minor", message: "Nome pouco claro.", file: "src/pix.ts", line: 1 }],
    });
    const status = await h.call("get_issue_status");
    expect(status.text).toContain("<quality-gates>");
    expect(status.text).toContain("Iteração 1, code-reviewer: passou. Segue o CLAUDE.md.");
    expect(status.text).toContain("[minor] src/pix.ts:1 Nome pouco claro.");
    expect(status.text).toContain("<tarefas-executadas>");
    expect(status.text).toContain("T-1 concluída (aaaaaaa). Implementar T-1");
  });

  it("aprovar o checkpoint 2 ainda não está disponível (P5)", async () => {
    const { h } = await implemented({ state: "impl_review" });
    expect(await h.call("approve_checkpoint")).toEqual(
      refusal(GATE_MESSAGES.checkpoint2Unavailable),
    );
    expect(h.sent("POST", "/approvals")).toEqual([]);
  });
});
