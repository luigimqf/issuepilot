// `start_implementation` e `complete_plan_task` (feature 013).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { GATE_MESSAGES, PR_MESSAGES, SPEC_MESSAGES, type GateRun } from "@issue-pilot/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiError,
  BRANCH,
  disposeAll,
  KEY,
  OTHER_REPOSITORY,
  pipelineHarness,
  planTask,
  REPOSITORY,
  SPEC_DIR,
} from "./pipeline-harness.js";

// Git de verdade a cada teste: com a máquina ocupada (`pnpm test` roda os pacotes em paralelo), 5 s não bastam.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

afterEach(disposeAll);

const AT = "2026-12-16T12:00:00.000Z";
const DONE = { status: "done" as const, completedAt: AT };
const refusal = (text: string) => ({ text, isError: true });

const failedRun = (over: Partial<GateRun>): GateRun => ({
  id: "0190a000-0000-7000-8000-000000000100",
  specVersion: 1,
  cycle: 1,
  iteration: 1,
  agent: "test_runner",
  result: "failed",
  blocking: true,
  summary: "2 testes falharam.",
  findings: [],
  commitSha: "a".repeat(40),
  startedAt: AT,
  finishedAt: AT,
  createdAt: AT,
  ...over,
});

describe("start_implementation", () => {
  it("cria a branch, transiciona e devolve o delta, os comandos e os critérios", async () => {
    const h = await pipelineHarness();
    const result = await h.call("start_implementation", { branchName: BRANCH });
    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain(GATE_MESSAGES.started(2, BRANCH));
    for (const text of [
      "[implementar] T-1",
      "[implementar] T-2",
      "Comando de teste: pnpm test",
      "Comando de lint: pnpm lint",
      "AC-2: Libera o pedido.",
      "Iteração em curso: 1 de 3",
    ]) {
      expect(result.text).toContain(text);
    }
    expect(h.git("branch", "--show-current")).toBe(BRANCH);
    expect(h.sent("POST", "/transitions")).toEqual([
      expect.objectContaining({
        agent: null,
        body: { to: "implementing", repositoryId: REPOSITORY, branchName: BRANCH },
      }),
    ]);
    // A spec continua na pasta, para o primeiro commit do implementer.
    expect(existsSync(join(h.root, SPEC_DIR, "spec.md"))).toBe(true);
  });

  it("sem nome informado: o padrão, ou a convenção do projeto quando dá para preencher", async () => {
    const standard = await pipelineHarness();
    await standard.call("start_implementation");
    expect(standard.git("branch", "--show-current")).toBe(
      "feat/PAG-42-reprocessar-pagamentos-a-noite",
    );
    const convention = await pipelineHarness({ branchConvention: "{issueKey}/{slug}" });
    await convention.call("start_implementation");
    expect(convention.git("branch", "--show-current")).toBe(
      "PAG-42/reprocessar-pagamentos-a-noite",
    );
    // Convenção em texto corrido: só o agente sabe aplicar.
    const prose = await pipelineHarness({
      branchConvention: "use fix/ para bug e feat/ para o resto",
    });
    const asked = await prose.call("start_implementation");
    expect(asked.isError).toBe(true);
    expect(asked.text).toContain("branchName");
    expect(prose.sent("POST", "/transitions")).toEqual([]);
  });

  it.each(["main", "feat/pix", "feat/PAG-42 pix", "feat/PAG-421"])(
    "nome de branch recusado: %s",
    async (branchName) => {
      const h = await pipelineHarness();
      expect(await h.call("start_implementation", { branchName })).toEqual(
        refusal(GATE_MESSAGES.invalidBranch(branchName, KEY)),
      );
      expect(h.git("branch", "--show-current")).toBe("main");
    },
  );

  it("estado errado: o texto da spec, sem tocar no repositório", async () => {
    for (const state of ["ready", "spec_review", "impl_review", "done"] as const) {
      const h = await pipelineHarness({ state });
      expect(await h.call("start_implementation", { branchName: BRANCH }), state).toEqual(
        refusal(GATE_MESSAGES.wrongState),
      );
      expect(h.git("branch", "--show-current")).toBe("main");
    }
  });

  it("spec de outro repositório do projeto: cita o certo; se ele não existe mais, segue", async () => {
    const h = await pipelineHarness({ specRepositoryId: OTHER_REPOSITORY });
    expect(await h.call("start_implementation", { branchName: BRANCH })).toEqual(
      refusal(GATE_MESSAGES.otherRepository(1, KEY, "acme/checkout")),
    );
    const gone = await pipelineHarness({
      specRepositoryId: "0190a000-0000-7000-8000-0000000000ff",
    });
    expect((await gone.call("start_implementation", { branchName: BRANCH })).isError).toBe(false);
  });

  it("spec local editada ou ausente: os textos da 011", async () => {
    const edited = await pipelineHarness();
    edited.writeSpec("# Outra spec\n");
    expect(await edited.call("start_implementation", { branchName: BRANCH })).toEqual(
      refusal(SPEC_MESSAGES.localDiverged(1)),
    );
    const missing = await pipelineHarness();
    missing.git("clean", "--quiet", "--force", "-d", ".issue-pilot");
    expect(await missing.call("start_implementation", { branchName: BRANCH })).toEqual(
      refusal(SPEC_MESSAGES.localMissing(KEY)),
    );
  });

  it("mudança sem commit fora da pasta da spec: recusa e nada é perdido", async () => {
    const h = await pipelineHarness();
    h.write("src/rascunho.ts", "x\n");
    expect(await h.call("start_implementation", { branchName: BRANCH })).toEqual(
      refusal(GATE_MESSAGES.dirtyOnStart(["src/rascunho.ts"])),
    );
    expect(existsSync(join(h.root, "src/rascunho.ts"))).toBe(true);
  });

  it("retoma em implementing: volta à branch gravada, sem transição, com o que falhou nos gates", async () => {
    const h = await pipelineHarness({
      state: "implementing",
      branchName: BRANCH,
      gateIteration: 1,
      tasks: [planTask("T-1", DONE), planTask("T-2", DONE)],
      gateRuns: [
        failedRun({
          findings: [{ severity: "major", message: "Espera 200.", file: "pix.test.ts", line: 9 }],
        }),
      ],
    });
    h.git("branch", BRANCH);
    const result = await h.call("start_implementation");
    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain("Iteração em curso: 2 de 3");
    expect(result.text).toContain("Iteração 1, test-runner: falhou. 2 testes falharam.");
    expect(result.text).toContain("pix.test.ts:9 Espera 200.");
    expect(result.text).not.toContain("Implementando 0");
    expect(h.git("branch", "--show-current")).toBe(BRANCH);
    expect(h.sent("POST", "/transitions")).toEqual([]);
  });

  it("de escalated: transiciona e ainda mostra o que falhou no ciclo anterior", async () => {
    const h = await pipelineHarness({
      state: "escalated",
      branchName: BRANCH,
      gateIteration: 3,
      tasks: [planTask("T-1", DONE)],
      gateRuns: [
        failedRun({ iteration: 3, agent: "security_auditor", summary: "Segredo no commit." }),
      ],
    });
    h.git("branch", BRANCH);
    const result = await h.call("start_implementation", { branchName: "feat/PAG-42-outra" });
    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain("Segredo no commit.");
    expect(result.text).toContain("Iteração em curso: 1 de 3");
    // A branch é a da tarefa, não a sugerida de novo pelo agente.
    expect(h.sent("POST", "/transitions")[0]!.body).toMatchObject({ branchName: BRANCH });
  });

  it("de in_code_review com mudanças pedidas: transiciona e manda escrever o delta do revisor", async () => {
    const feedbackId = "0190a000-0000-7000-8000-00000000f001";
    const h = await pipelineHarness({
      state: "in_code_review",
      branchName: BRANCH,
      tasks: [planTask("T-1", DONE)],
      pullRequest: { number: 7, state: "changes_requested" },
      pendingFeedback: [
        {
          id: feedbackId,
          checkpoint: "pull_request",
          source: "reviewer",
          reviewerLogin: "rita",
          body: "Trocar o cron por fila.",
          origin: "accepted",
          warningJustification: null,
          overriddenRules: [],
        },
      ],
    });
    h.git("branch", BRANCH);
    const result = await h.call("start_implementation");
    expect(result.isError, result.text).toBe(false);
    expect(h.sent("POST", "/transitions")).toEqual([
      expect.objectContaining({
        agent: null,
        body: { to: "implementing", repositoryId: REPOSITORY, branchName: BRANCH },
      }),
    ]);
    expect(result.text).toContain(PR_MESSAGES.reviewerDeltaPending("rita", KEY));
    expect(result.text).toContain(feedbackId);
    expect(h.git("branch", "--show-current")).toBe(BRANCH);
  });

  it("de in_code_review com o PR em changes_requested e sem pedido pendente (recusado): transiciona", async () => {
    const h = await pipelineHarness({
      state: "in_code_review",
      branchName: BRANCH,
      tasks: [planTask("T-1", DONE)],
      pullRequest: { number: 7, state: "changes_requested" },
    });
    h.git("branch", BRANCH);
    const result = await h.call("start_implementation");
    expect(result.isError, result.text).toBe(false);
    expect(h.sent("POST", "/transitions")).toHaveLength(1);
  });

  it("de in_code_review sem mudanças pedidas: recusa com o texto da spec, sem tocar no repositório", async () => {
    const h = await pipelineHarness({
      state: "in_code_review",
      branchName: BRANCH,
      pullRequest: { number: 7, state: "ready_for_review" },
    });
    h.git("branch", BRANCH);
    expect(await h.call("start_implementation")).toEqual(
      refusal(PR_MESSAGES.noChangesRequested(KEY)),
    );
    expect(h.git("branch", "--show-current")).toBe("main");
    expect(h.sent("POST", "/transitions")).toEqual([]);
  });

  it("branch gravada que não está nesta cópia: avisa, sem criar outra vazia", async () => {
    const h = await pipelineHarness({ state: "implementing", branchName: BRANCH });
    expect(await h.call("start_implementation")).toEqual(
      refusal(GATE_MESSAGES.branchMissing(BRANCH)),
    );
  });

  it("recusa do servidor na transição (pendência, outra sessão): o texto dele", async () => {
    const h = await pipelineHarness({
      intercept: (seen) =>
        seen.path.endsWith("/transitions")
          ? apiError(409, "INVALID_TRANSITION", GATE_MESSAGES.wrongState)
          : undefined,
    });
    expect(await h.call("start_implementation", { branchName: BRANCH })).toEqual(
      refusal(GATE_MESSAGES.wrongState),
    );
  });

  it("em quality_check: abre a branch e manda retomar os gates (P4)", async () => {
    const h = await pipelineHarness({
      state: "quality_check",
      branchName: BRANCH,
      gateIteration: 1,
      tasks: [planTask("T-1", DONE)],
    });
    h.git("branch", BRANCH);
    const result = await h.call("start_implementation");
    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain("start_quality_gates");
    expect(h.git("branch", "--show-current")).toBe(BRANCH);
    expect(h.sent("POST", "/transitions")).toEqual([]);
  });
});

describe("complete_plan_task", () => {
  const started = async (options = {}) => {
    const h = await pipelineHarness(options);
    const result = await h.call("start_implementation", { branchName: BRANCH });
    expect(result.isError, result.text).toBe(false);
    h.write("src/a.ts", "a\n");
    return { h, commit: h.commit("feat: T-1") };
  };

  it("marca com o commit atual, em nome do implementer", async () => {
    const { h, commit } = await started();
    expect(
      await h.call("complete_plan_task", { code: "T-1", status: "done", agent: "implementer" }),
    ).toEqual({ text: GATE_MESSAGES.taskDone("T-1", commit.slice(0, 7)), isError: false });
    expect(h.sent("PATCH", "/plan-tasks/T-1")[0]).toMatchObject({
      agent: "implementer",
      body: { status: "done", commitSha: commit },
    });
    // O delta mudou: a próxima leitura já vem sem a tarefa.
    const again = await h.call("start_implementation");
    expect(again.text).not.toContain("[implementar] T-1");
    expect(again.text).toContain("[implementar] T-2");
  });

  it("reverte uma invalidada; aceita um commit anterior da branch", async () => {
    const invalidated = { ...DONE, status: "invalidated" as const, completedCommitSha: "abc1234" };
    const { h, commit } = await started({ tasks: [planTask("T-1", invalidated)] });
    h.write("src/b.ts", "b\n");
    h.commit("outro");
    const result = await h.call("complete_plan_task", {
      code: "T-1",
      status: "reverted",
      commitSha: commit.slice(0, 10),
    });
    expect(result.text).toBe(GATE_MESSAGES.taskReverted("T-1", commit.slice(0, 7)));
    expect(h.sent("PATCH", "/plan-tasks/T-1")[0]!.body).toMatchObject({ commitSha: commit });
  });

  it("outra branch aberta: recusa sem chamar a API", async () => {
    const { h } = await started();
    h.git("switch", "--quiet", "-c", "spike/outra");
    expect(await h.call("complete_plan_task", { code: "T-1", status: "done" })).toEqual(
      refusal(GATE_MESSAGES.wrongBranch(BRANCH)),
    );
    expect(h.sent("PATCH", "/plan-tasks/T-1")).toEqual([]);
  });

  it("commit que não está na branch: recusa sem chamar a API", async () => {
    const { h } = await started();
    expect(
      await h.call("complete_plan_task", { code: "T-1", status: "done", commitSha: "0000000" }),
    ).toEqual(refusal(GATE_MESSAGES.unknownCommit("0000000")));
    expect(h.sent("PATCH", "/plan-tasks/T-1")).toEqual([]);
  });
});
