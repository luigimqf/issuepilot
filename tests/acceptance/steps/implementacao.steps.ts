// Steps de RF-021 e RF-022 (implementação e quality gates), feature 013. A simulação dos agentes está em
// implementacao.shared.ts; "vejo {string}" (autenticacao.steps.ts) confere a saída do CLI na execução inteira.
import { randomBytes } from "node:crypto";
import { expect } from "@playwright/test";
import { startFakeOsv } from "../../support/fake-osv.js";
import { gitOnlyDir } from "../../support/mcp-client.js";
import { cli, run } from "./cli.steps.js";
import { Given, Then, When, type World } from "./fixtures.js";
import { issueState, KEY, sendFeedback, waitCommentWith } from "./feedback.shared.js";
import {
  ACCEPTED,
  approvedWithThreeTasks,
  BRANCH,
  failUntilEscalated,
  fixAndReopen,
  type GateName,
  gateRunsOf,
  implementDelta,
  implemented,
  recordGate,
  runDevUntilGates,
  runGates,
  startGates,
  startImplementation,
  statusOf,
  taskFile,
} from "./implementacao.shared.js";
import { intakeSetup } from "./intake.shared.js";
import { callTool, specOf } from "./spec.shared.js";

interface PlanTaskBody {
  code: string;
  status: string;
  completedCommitSha?: string | null;
  revertedAt?: string | null;
  revertedCommitSha?: string | null;
}

const tasksOf = async (world: Parameters<typeof specOf>[0]) =>
  new Map(
    ((await specOf(world, KEY))!.planTasks as unknown as PlanTaskBody[]).map((task) => [
      task.code,
      task,
    ]),
  );

// ── RF-021: preparação ──

Given(/^"PAG-42" em "spec_approved" com T-1, T-2 e T-3 "pending"$/, async ({ world }) => {
  await approvedWithThreeTasks(world);
  expect(await issueState(world)).toBe("spec_approved");
});

Given(/^a spec v2 com T-1 e T-2 "done", T-3 "invalidated" e T-4 "pending"$/, async ({ world }) => {
  await implemented(world);
  await runGates(world);
  expect(await issueState(world)).toBe("impl_review");
  await sendFeedback(world, "usar fila em vez de cron para o reprocessamento");
  const tasks = await tasksOf(world);
  expect([...tasks].map(([code, task]) => `${code} ${task.status}`)).toEqual([
    "T-1 done",
    "T-2 done",
    "T-3 invalidated",
    "T-4 pending",
  ]);
  world.data.filesOfT1 = (await cli(world)).git("log", "--format=%H", "--", taskFile("T-1"));
});

Given('"PAG-42" em "impl_review" com todos os gates aprovados', async ({ world }) => {
  await implemented(world);
  await runGates(world);
  expect(await issueState(world)).toBe("impl_review");
});

Given('"PAG-42" escalada pelos quality gates', async ({ world }) => {
  await implemented(world);
  await failUntilEscalated(world, "security-auditor");
  expect(await issueState(world)).toBe("escalated");
});

Given(
  "que abro o Claude Code no clone de {string}, do mesmo projeto",
  async ({ world }, fullName: string) => {
    const { tenant, projectId } = await intakeSetup(world);
    const admin = tenant.people.admin!.token;
    const available = await world.call<{ data: Array<{ externalId: string; fullName: string }> }>(
      "GET",
      "/integrations/git/repositories",
      { token: admin },
    );
    const repo = available.body.data.find((item) => item.fullName === fullName)!;
    const linked = await world.call("POST", `/projects/${projectId}/repositories`, {
      token: admin,
      body: { externalId: repo.externalId },
    });
    expect(linked.status, JSON.stringify(linked.body)).toBe(201);
    // Outra sessão do Claude Code, na pasta do outro repositório.
    await (await cli(world)).close();
    world.data.cli = undefined;
    world.data.remote = `git@github.com:${fullName}.git`;
  },
);

// ── RF-021: ações e verificações ──

When("rodo o dev da tarefa sem rodar os gates", async ({ world }) => {
  await runDevUntilGates(world);
});

When("rodo o dev da tarefa de novo", async ({ world }) => {
  await startImplementation(world);
  await startGates(world);
});

Then("a branch {string} é criada", async ({ world }, branch: string) => {
  expect(branch).toBe(BRANCH);
  expect((await cli(world)).git("branch", "--show-current")).toBe(branch);
  expect((await statusOf(world)).branchName).toBe(branch);
});

Then(
  /^T-1, T-2 e T-3 são implementadas em ordem, cada uma marcada "done" com o commit$/,
  async ({ world }) => {
    const session = await cli(world);
    const commits = session.git("log", "--reverse", "--format=%H", "main..HEAD").split(/\r?\n/);
    expect(commits).toHaveLength(3);
    const tasks = await tasksOf(world);
    expect(["T-1", "T-2", "T-3"].map((code) => tasks.get(code)!.completedCommitSha)).toEqual(
      commits,
    );
    for (const code of ["T-1", "T-2", "T-3"]) expect(tasks.get(code)!.status).toBe("done");
    // Os arquivos da spec entram no primeiro commit da branch.
    expect(session.git("show", "--name-only", "--format=", commits[0]!)).toContain(
      `.issue-pilot/specs/${KEY}/spec.md`,
    );
  },
);

Then("a IA reverte T-3, implementa T-4 e não altera os arquivos de T-1", async ({ world }) => {
  const session = await cli(world);
  const tasks = await tasksOf(world);
  expect(tasks.get("T-3")).toMatchObject({
    status: "invalidated",
    revertedCommitSha: expect.stringMatching(/^[0-9a-f]{40}$/),
  });
  expect(tasks.get("T-4")!.status).toBe("done");
  expect(session.readFile(taskFile("T-3"))).toBeNull();
  expect(session.readFile(taskFile("T-4"))).not.toBeNull();
  expect(session.git("log", "--format=%H", "--", taskFile("T-1"))).toBe(world.data.filesOfT1);
});

Then("T-3 não volta a aparecer no delta", async ({ world }) => {
  const { tenant } = await intakeSetup(world);
  const repositories = await world.call<{ data: Array<{ id: string }> }>(
    "GET",
    `/projects/${(await intakeSetup(world)).projectId}/repositories`,
    { token: tenant.people.admin!.token },
  );
  const context = await world.call<{ pendingDelta: unknown[] }>(
    "GET",
    `/issues/${KEY}/context?repositoryId=${repositories.body.data[0]!.id}`,
    { token: world.data.cliToken as string },
  );
  expect(context.status, JSON.stringify(context.body)).toBe(200);
  expect(context.body.pendingDelta).toEqual([]);
});

Then("o próximo dev executa só o delta", async ({ world }) => {
  const started = await startImplementation(world);
  expect(started.text).toContain(`Implementando 2 tarefa(s) do plano na branch ${BRANCH}.`);
  expect(await implementDelta(world)).toEqual(["T-3", "T-4"]);
});

Then(
  "a tarefa passou a {string} com o contador de iterações zerado",
  async ({ world }, state: string) => {
    const { tenant } = await intakeSetup(world);
    const transitions = await world.issueEvents(
      tenant,
      world.data.issueId as string,
      "issue.transitioned",
    );
    expect(transitions.map((event) => event.to_state).slice(-3)).toEqual([
      "escalated",
      state,
      "quality_check",
    ]);
    // O dev já reabriu os gates: a contagem recomeçou em 1, num ciclo novo.
    expect(await statusOf(world)).toMatchObject({ state: "quality_check", gateIteration: 1 });
    expect(await gateRunsOf(world)).toEqual([]);
  },
);

Then("a tarefa continua em {string}", async ({ world }, state: string) => {
  expect(await issueState(world)).toBe(state);
});

// ── RF-022: gates ──

Given('"PAG-42" implementada, pronta para os quality gates', async ({ world }) => {
  // Os cenários de segurança trocam o PATH antes de a sessão de CLI subir.
  world.data.prepareGates = true;
});

When("os gates rodam na iteração 1 e todos os bloqueantes passam", async ({ world }) => {
  await implemented(world);
  await runGates(world);
});

Given("que todos os gates passaram", async ({ world }) => {
  await implemented(world);
  await runGates(world);
  expect(await issueState(world)).toBe("impl_review");
});

Then(
  "o status mostra o relatório com testes, revisão, segurança, cada AC com sua evidência e as tarefas executadas",
  async ({ world }) => {
    const output = await run(world, "get_issue_status", { issueKey: KEY });
    for (const text of [
      "Iteração 1, test-runner: passou. 120 testes passaram.",
      "Iteração 1, code-reviewer: passou.",
      "Iteração 1, security-auditor: passou.",
      "Iteração 1, acceptance-verifier: passou.",
      "AC-1: tests/pix.test.ts:10",
      "AC-2: tests/pix.test.ts:11",
      "AC-3: tests/pix.test.ts:12",
    ]) {
      expect(output).toContain(text);
    }
    const tasks = await tasksOf(world);
    for (const code of ["T-1", "T-2", "T-3"]) {
      const commit = tasks.get(code)!.completedCommitSha!.slice(0, 7);
      expect(output).toContain(`${code} concluída (${commit}).`);
    }
  },
);

Then("o status mostra {string}", async ({ world }, text: string) => {
  expect(await run(world, "get_issue_status", { issueKey: KEY })).toContain(text);
});

When(
  "o {string} falha na iteração 1 com {string}",
  async ({ world }, gate: string, summary: string) => {
    await implemented(world);
    await runGates(world, { [gate as GateName]: { result: "failed", summary } });
  },
);

Given("que o {string} falhou na iteração 1", async ({ world }, gate: string) => {
  await implemented(world);
  await runGates(world, { [gate as GateName]: { result: "failed", summary: "2 testes falharam" } });
  expect(await issueState(world)).toBe("implementing");
});

Then("depois da correção, os gates rodam na iteração 2", async ({ world }) => {
  await fixAndReopen(world, 2);
  expect(world.data.cliOutput).toContain("Rodando quality gates (iteração 2 de 3)...");
  await runGates(world);
  expect((await gateRunsOf(world)).map((item) => item.iteration)).toEqual([
    ...[1, 1, 1, 1],
    ...[2, 2, 2, 2],
  ]);
  expect(await issueState(world)).toBe("impl_review");
});

When(
  /^o "code-reviewer" (passa|falha) na iteração 1 com um achado "(minor|critical)"$/,
  async ({ world }, outcome: string, severity: string) => {
    await implemented(world);
    if (severity === "critical") {
      // O modelo se contradiz: aprovado com achado crítico. O servidor recusa.
      const refused = await recordGate(world, "code-reviewer", {
        result: "passed",
        summary: "Aprovado.",
        findings: [{ severity, file: "src/pix.ts", line: 12, message: "Fere o CLAUDE.md." }],
      });
      world.data.contradiction = refused;
    }
    await runGates(world, {
      "code-reviewer": {
        result: outcome === "passa" ? "passed" : "failed",
        summary: "Revisão concluída.",
        findings: [{ severity, file: "src/pix.ts", line: 12, message: "Nome pouco claro." }],
      },
    });
  },
);

Then(
  "o code-reviewer não pode ser registrado como aprovado com um achado crítico",
  async ({ world }) => {
    expect((world.data.contradiction as { isError: boolean }).isError).toBe(true);
    const runs = (await gateRunsOf(world)).filter((item) => item.agent === "code_reviewer");
    expect(runs.map((item) => item.result)).toEqual(["failed"]);
  },
);

When(
  /^o "acceptance-verifier" não encontra evidência para (AC-\d+)$/,
  async ({ world }, criterion: string) => {
    await implemented(world);
    await runGates(world, { "acceptance-verifier": ACCEPTED([criterion]) });
  },
);

When("o {string} falha nas iterações 1, 2 e 3", async ({ world }, gate: string) => {
  await implemented(world);
  await failUntilEscalated(world, gate as GateName);
});

Then(
  "um comentário no Jira e o status mostram o que falhou em cada iteração",
  async ({ world }) => {
    const { dev } = await intakeSetup(world);
    const lines = [1, 2, 3].map(
      (iteration) => `Iteração ${iteration}, security-auditor: falhou. Problema ${iteration}`,
    );
    await waitCommentWith(world, [
      `Os quality gates falharam 3 vezes e a tarefa foi escalada para ${dev.name}.`,
      ...lines,
    ]);
    const output = await run(world, "get_issue_status", { issueKey: KEY });
    for (const line of lines) expect(output).toContain(line);
  },
);

// ── RF-022: segurança, hook e retomada ──

const branchFile = (world: World, path: string, content: string) => {
  world.data.branchFiles = {
    ...(world.data.branchFiles as Record<string, string> | undefined),
    [path]: content,
  };
};

Given("que o gitleaks e o osv-scanner não estão instalados", async ({ world }) => {
  const osv = await startFakeOsv();
  world.cleanup.push(() => osv.close());
  world.data.cliPathDirs = [gitOnlyDir()];
  world.data.cliEnv = { NODE_ENV: "test", OSV_API_URL: osv.url };
});

Given("que o osv.dev não responde", async ({ world }) => {
  // Porta reservada: a conexão é recusada na hora.
  world.data.cliEnv = { NODE_ENV: "test", OSV_API_URL: "http://127.0.0.1:1" };
});

Given(
  "que a branch acrescenta ao lockfile o pacote {string} {string}",
  async ({ world }, name: string, version: string) => {
    const packages = { "": { name: "app" }, [`node_modules/${name}`]: { version } };
    branchFile(world, "package-lock.json", JSON.stringify({ lockfileVersion: 3, packages }));
  },
);

Given("um commit da branch com um token do GitHub", async ({ world }) => {
  // Montado na hora: nenhum token, nem de mentira, fica escrito no repositório.
  world.data.secret = ["ghp", randomBytes(18).toString("hex")].join("_");
  branchFile(world, "src/config.txt", `# config\ntoken ${world.data.secret as string}\n`);
});

Given("que a branch muda só o {string}", async ({ world }, file: string) => {
  branchFile(world, file, "<project><dependencies/></project>\n");
});

/** O gate como o agente o conduz: roda a verificação e registra o que ela devolveu. */
When("o security-auditor roda", async ({ world }) => {
  // A sessão já pode estar aberta com o PATH da máquina: abre outra, só com o git.
  const previous = world.data.cli as { close(): Promise<void> } | undefined;
  if (previous) {
    await previous.close();
    world.data.cli = undefined;
  }
  await implemented(world);
  const scan = await callTool(world, "run_security_scan", { issueKey: KEY });
  expect(scan.isError, scan.text).toBe(false);
  world.data.devOutput = `${world.data.devOutput as string}\n${scan.text}`;
  const result = scan.text.match(/^Resultado das ferramentas: (passed|failed|error)$/m)?.[1];
  expect(result, scan.text).toBeDefined();
  // Sem os achados nem o texto do problema: o agente os esqueceu, e a ferramenta os acrescenta.
  await runGates(world, {
    "security-auditor": {
      result: result as "passed" | "failed" | "error",
      summary: result === "error" ? "A verificação não terminou." : "Verificação concluída.",
    },
  });
});

Then("o relatório aponta {string} e não mostra o segredo", async ({ world }, place: string) => {
  const output = await run(world, "get_issue_status", { issueKey: KEY });
  expect(output).toContain(`[critical] ${place} Segredo no commit`);
  const secret = world.data.secret as string;
  expect(output).not.toContain(secret);
  expect(world.data.devOutput).not.toContain(secret);
});

Then(
  "o gate termina com {string} e a tarefa vai para {string}",
  async ({ world }, result: string, state: string) => {
    const runs = (await gateRunsOf(world)).filter((item) => item.agent === "security_auditor");
    expect(runs.map((item) => item.result)).toEqual([result]);
    expect(await issueState(world)).toBe(state);
    if (result === "error") {
      expect(world.data.cliOutput).toContain(
        "O gate security-auditor não pôde rodar: Não foi possível consultar o osv.dev para verificar as dependências. ",
      );
    }
  },
);

Then("um comentário no Jira diz que o gate não pôde rodar", async ({ world }) => {
  const { dev } = await intakeSetup(world);
  await waitCommentWith(world, [
    `O gate security-auditor não pôde rodar e a tarefa foi escalada para ${dev.name}.`,
    "Não foi possível consultar o osv.dev",
  ]);
});

When("o agente tenta {string} da branch da tarefa", async ({ world }, command: string) => {
  const session = await cli(world);
  // Um comando comum passa sem consulta nenhuma.
  expect(session.hook("git status").code).toBe(0);
  world.data.hook = session.hook(command);
});

Then("o hook bloqueia com {string}", async ({ world }, text: string) => {
  const hook = world.data.hook as { code: number | null; stderr: string };
  expect(hook.stderr).toContain(text);
  // Código 2: o Claude Code não roda o comando e mostra o stderr ao agente.
  expect(hook.code).toBe(2);
});

Then("o hook não bloqueia", async ({ world }) => {
  expect(world.data.hook).toEqual({ code: 0, stderr: "" });
});

Given(
  "que só o {string} e o {string} foram registrados e a sessão caiu",
  async ({ world }, first: string, second: string) => {
    await implemented(world);
    for (const gate of [first, second]) {
      const recorded = await recordGate(world, gate as GateName);
      expect(recorded.isError, recorded.text).toBe(false);
    }
    expect(await issueState(world)).toBe("quality_check");
  },
);

Then(
  "só o {string} e o {string} estão pendentes",
  async ({ world }, first: string, second: string) => {
    expect((await statusOf(world)).pendingGates).toEqual(
      [first, second].map((gate) => gate.split("-").join("_")),
    );
    for (const gate of [first, second]) await recordGate(world, gate as GateName);
    expect(await issueState(world)).toBe("impl_review");
    expect(await gateRunsOf(world)).toHaveLength(4);
  },
);
