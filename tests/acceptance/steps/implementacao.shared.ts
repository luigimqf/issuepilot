// Preparação e simulação comuns de RF-021 e RF-022 (feature 013). O `/issue-pilot:dev` é um comando do plugin que
// delega a agentes: aqui o `implementer` é um arquivo e um commit por tarefa do plano, e cada gate registra um
// resultado programado. As ferramentas, o Git e o servidor são os reais.
import { expect } from "@playwright/test";
import { cli } from "./cli.steps.js";
import type { World } from "./fixtures.js";
import { KEY, reviewWithThreeTasks } from "./feedback.shared.js";
import { callTool, specOf } from "./spec.shared.js";

export const BRANCH = `feat/${KEY}-reprocessamento`;

export const GATES = [
  "test-runner",
  "code-reviewer",
  "security-auditor",
  "acceptance-verifier",
] as const;
export type GateName = (typeof GATES)[number];

export interface GateReport {
  result: "passed" | "failed" | "error";
  summary: string;
  findings?: Array<Record<string, unknown>>;
}

/** Arquivo que o `implementer` simulado escreve para uma tarefa do plano. */
export const taskFile = (code: string) => `src/${code}.txt`;

/** O que o dev veria na execução inteira do comando: a saída de cada ferramenta, na ordem. */
async function step(world: World, tool: string, args: Record<string, unknown>) {
  const before = (world.data.devOutput as string | undefined) ?? "";
  const result = await callTool(world, tool, args);
  world.data.devOutput = `${before}${before ? "\n" : ""}${result.text}`;
  world.data.cliOutput = world.data.devOutput;
  return result;
}

/** A tarefa em `spec_approved`, com a v1 de três tarefas, pelo fluxo real da 011. */
export async function approvedWithThreeTasks(world: World): Promise<void> {
  if (world.data.implementationReady) return;
  await reviewWithThreeTasks(world);
  const approved = await callTool(world, "approve_checkpoint", { issueKey: KEY });
  expect(approved.isError, approved.text).toBe(false);
  world.data.implementationReady = true;
}

/** `start_implementation`: prepara (ou retoma) a branch e leva a tarefa a `implementing`. */
export async function startImplementation(world: World) {
  world.data.devOutput = undefined;
  return step(world, "start_implementation", { issueKey: KEY, branchName: BRANCH });
}

/** O `implementer` simulado: executa o delta que o servidor aponta, um commit por tarefa. */
export async function implementDelta(world: World): Promise<string[]> {
  const session = await cli(world);
  const spec = (await specOf(world, KEY)) as unknown as {
    planTasks: Array<{
      code: string;
      status: string;
      completedAt?: string | null;
      revertedAt?: string | null;
    }>;
  };
  const done: string[] = [];
  for (const task of spec.planTasks) {
    const reverting = task.status === "invalidated" && task.completedAt && !task.revertedAt;
    if (task.status !== "pending" && !reverting) continue;
    if (reverting) session.git("rm", "--quiet", taskFile(task.code));
    else session.writeFile(taskFile(task.code), `${task.code}\n`);
    session.commitAll(`feat: ${task.code}`);
    const marked = await step(world, "complete_plan_task", {
      issueKey: KEY,
      code: task.code,
      status: reverting ? "reverted" : "done",
      agent: "implementer",
    });
    expect(marked.isError, marked.text).toBe(false);
    done.push(task.code);
  }
  return done;
}

export const startGates = (world: World) => step(world, "start_quality_gates", { issueKey: KEY });

/** O comando até abrir a iteração de gates; para na primeira recusa. */
export async function runDevUntilGates(world: World): Promise<void> {
  const started = await startImplementation(world);
  if (started.isError) return;
  await implementDelta(world);
  const files = Object.entries((world.data.branchFiles ?? {}) as Record<string, string>);
  if (files.length > 0) {
    const session = await cli(world);
    for (const [path, content] of files) session.writeFile(path, content);
    session.commitAll("feat: arquivos do cenário");
  }
  await startGates(world);
}

/** A tarefa implementada, com a iteração 1 dos gates aberta. */
export async function implemented(world: World): Promise<void> {
  if (world.data.gatesOpen) return;
  await approvedWithThreeTasks(world);
  await runDevUntilGates(world);
  expect(world.data.cliOutput).toContain("Rodando quality gates (iteração 1 de 3)...");
  world.data.gatesOpen = true;
}

export const ACCEPTED = (missing: string[] = []): GateReport => ({
  result: missing.length > 0 ? "failed" : "passed",
  summary: missing.length > 0 ? "Há critério sem evidência." : "Todos os critérios têm evidência.",
  findings: ["AC-1", "AC-2", "AC-3"].map((code, index) => ({
    severity: missing.includes(code) ? "critical" : "info",
    message: missing.includes(code) ? "Nenhum teste nem código encontrado." : "Coberto.",
    acceptanceCriterion: code,
    evidence: missing.includes(code) ? null : `tests/pix.test.ts:${index + 10}`,
  })),
});

const PASSED: Record<GateName, GateReport> = {
  "test-runner": { result: "passed", summary: "120 testes passaram." },
  "code-reviewer": { result: "passed", summary: "Segue o CLAUDE.md." },
  "security-auditor": { result: "passed", summary: "Sem segredos nem vulnerabilidades novas." },
  "acceptance-verifier": ACCEPTED(),
};

export async function recordGate(world: World, gate: GateName, report?: GateReport) {
  const { result, summary, findings } = report ?? PASSED[gate];
  return step(world, "record_gate_result", {
    issueKey: KEY,
    gate,
    result,
    summary,
    findings: findings ?? [],
  });
}

/** Uma iteração inteira: os quatro gates, com os resultados trocados que o cenário pedir. */
export async function runGates(
  world: World,
  overrides: Partial<Record<GateName, GateReport>> = {},
): Promise<void> {
  for (const gate of GATES) {
    const recorded = await recordGate(world, gate, overrides[gate]);
    expect(recorded.isError, recorded.text).toBe(false);
  }
}

/** A correção do `implementer` depois de uma falha: um commit novo e a iteração seguinte. */
export async function fixAndReopen(world: World, iteration: number): Promise<void> {
  const started = await step(world, "start_implementation", { issueKey: KEY });
  expect(started.isError, started.text).toBe(false);
  const session = await cli(world);
  session.writeFile("src/correcao.txt", `iteração ${iteration}\n`);
  session.commitAll(`fix: correção da iteração ${iteration}`);
  const opened = await startGates(world);
  expect(opened.isError, opened.text).toBe(false);
}

/** Falha o gate em todas as iterações até o limite padrão (3). */
export async function failUntilEscalated(world: World, gate: GateName): Promise<void> {
  for (let iteration = 1; iteration <= 3; iteration += 1) {
    if (iteration > 1) await fixAndReopen(world, iteration);
    await runGates(world, { [gate]: { result: "failed", summary: `Problema ${iteration}` } });
  }
}

export interface GateRunBody {
  iteration: number;
  cycle: number;
  agent: string;
  result: string;
  commitSha: string;
}

export async function gateRunsOf(world: World): Promise<GateRunBody[]> {
  const listed = await world.call<{ data: GateRunBody[] }>("GET", `/issues/${KEY}/gate-runs`, {
    token: world.data.cliToken as string,
  });
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  return listed.body.data;
}

export interface StatusBody {
  state: string;
  gateIteration: number;
  branchName: string | null;
  pendingGates: string[];
}

export async function statusOf(world: World): Promise<StatusBody> {
  const status = await world.call<StatusBody>("GET", `/issues/${KEY}/status`, {
    token: world.data.cliToken as string,
  });
  expect(status.status, JSON.stringify(status.body)).toBe(200);
  return status.body;
}
