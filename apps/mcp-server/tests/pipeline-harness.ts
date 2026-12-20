// Harness das ferramentas da feature 013: Git e arquivos da spec de verdade numa pasta temporária, e uma API
// simulada com memória (estado da tarefa, plano e execuções de gate), no formato do contrato.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GATE_AGENTS, type GateRun, type IssueState, type PlanTask } from "@issue-pilot/contracts";
import { specContentSha256 } from "@issue-pilot/contracts/spec-hash";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CommandRunner } from "../src/security-scan.js";
import { createServer } from "../src/server.js";

export const KEY = "PAG-42";
export const BRANCH = "feat/PAG-42-pix";
export const SPEC_DIR = `.issue-pilot/specs/${KEY}`;
const PROJECT = "0190a000-0000-7000-8000-000000000001";
export const REPOSITORY = "0190a000-0000-7000-8000-000000000003";
export const OTHER_REPOSITORY = "0190a000-0000-7000-8000-000000000004";
const TOKEN = `ipcli_${"t".repeat(43)}`;

const cleanup: Array<() => void | Promise<void>> = [];
/** Para o `afterEach` de quem usa o harness. */
export async function disposeAll(): Promise<void> {
  for (const dispose of cleanup.splice(0)) await dispose();
}

export interface Seen {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
  agent: string | null;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
export const apiError = (status: number, code: string, message: string) =>
  json(status, { code, message });

export const planTask = (code: string, over: Partial<PlanTask> = {}): PlanTask => ({
  code,
  description: `Implementar ${code}`,
  coversAcceptanceCriteria: ["AC-1"],
  expectedTests: `Teste de ${code}`,
  status: "pending",
  introducedInVersion: 1,
  invalidatedInVersion: null,
  completedAt: null,
  completedCommitSha: null,
  revertedAt: null,
  revertedCommitSha: null,
  ...over,
});

export function gitRepository() {
  const root = mkdtempSync(join(tmpdir(), "ip-pipeline-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (file: string, content: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  const commit = (message: string) => {
    git("add", "--all");
    git("commit", "--quiet", "--message", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet", "--initial-branch=main");
  for (const [key, value] of [
    ["user.name", "Testes"],
    ["user.email", "tests@example.com"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
  ] as const) {
    git("config", key, value);
  }
  write("CLAUDE.md", "# CLAUDE.md\n");
  const base = commit("base");
  return { root, git, write, commit, base };
}

export const pullRequestOf = (number: number, state: string) => ({
  id: "0190a000-0000-7000-8000-000000000020",
  repositoryId: REPOSITORY,
  number,
  url: `https://github.com/acme/payments/pull/${number}`,
  state,
  headBranch: BRANCH,
  baseBranch: "main",
  pendingReview: null,
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:00.000Z",
});

export interface HarnessOptions {
  state?: IssueState;
  tasks?: PlanTask[];
  branchName?: string | null;
  gateIteration?: number;
  gateRuns?: GateRun[];
  branchConvention?: string | null;
  /** Repositório para o qual a spec foi escrita. */
  specRepositoryId?: string;
  runCommand?: CommandRunner;
  findExecutable?: (name: string) => Promise<boolean>;
  /** osv.dev simulado; sem ele, o endereço não responde. */
  osv?: typeof fetch;
  /** Feature 014: o checkpoint 2 já foi aprovado neste ciclo. */
  approved?: boolean;
  /** Feature 014: a tarefa já tem PR. */
  pullRequest?: { number: number; state: string } | null;
  /** Feature 014: feedbacks liberados que o contexto entrega (o pedido do revisor). */
  pendingFeedback?: unknown[];
  /** Resposta no lugar da API simulada (devolver `undefined` segue o normal). */
  intercept?: (seen: Seen) => Response | undefined | "network_error";
}

const CONTENT = "# Spec — PAG-42\n\n## Contexto\n\n- AC-1: Gera o QR Code.\n- AC-2: Libera.\n";

export async function pipelineHarness(options: HarnessOptions = {}) {
  const repo = gitRepository();
  const api = {
    state: options.state ?? ("spec_approved" as IssueState),
    tasks: options.tasks ?? [planTask("T-1"), planTask("T-2")],
    branchName: options.branchName ?? null,
    gateIteration: options.gateIteration ?? 0,
    runs: options.gateRuns ?? [],
    approved: options.approved ?? false,
    pullRequest: options.pullRequest
      ? pullRequestOf(options.pullRequest.number, options.pullRequest.state)
      : (null as ReturnType<typeof pullRequestOf> | null),
  };
  // O `origin` do repositório local é uma cópia `--bare`: é para onde o `git push` da 014 vai. O endereço
  // que o MCP server usa para achar o repositório vinculado é o de `readOrigin`.
  const origin = mkdtempSync(join(tmpdir(), "ip-pipeline-origin-"));
  cleanup.push(() => rmSync(origin, { recursive: true, force: true, maxRetries: 3 }));
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  repo.git("remote", "add", "origin", origin);
  const remoteHead = (branch: string): string | null => {
    try {
      return execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
        cwd: origin,
        encoding: "utf8",
        stdio: "pipe",
      }).trim();
    } catch {
      return null;
    }
  };
  const planJson = { issueKey: KEY, specVersion: 1, tasks: [] };
  const version = {
    version: 1,
    repositoryId: options.specRepositoryId ?? REPOSITORY,
    contentMd: CONTENT,
    planJson,
    contentSha256: specContentSha256(CONTENT, planJson),
    acceptanceCriteria: [
      { code: "AC-1", text: "Gera o QR Code." },
      { code: "AC-2", text: "Libera o pedido." },
    ],
    sources: { ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc" },
    createdAt: "2026-12-16T12:00:00.000Z",
  };
  const issue = () => ({
    id: "0190a000-0000-7000-8000-000000000010",
    key: KEY,
    projectId: PROJECT,
    title: "Reprocessar pagamentos à noite",
    type: "feature",
    state: api.state,
    externalUrl: "https://acme.atlassian.net/browse/PAG-42",
    gateIteration: api.gateIteration,
    branchName: api.branchName,
  });
  const spec = () => ({
    issueKey: KEY,
    currentVersion: 1,
    approvedVersion: 1,
    current: version,
    planTasks: api.tasks,
  });
  const delta = () =>
    api.tasks.filter(
      (task) =>
        task.status === "pending" ||
        (task.status === "invalidated" && task.completedAt && !task.revertedAt),
    );
  const repository = (id: string, fullName: string) => ({
    id,
    projectId: PROJECT,
    provider: "github",
    fullName,
    defaultBranch: "main",
    claudeMd: { status: "valid", commitSha: "abc" },
  });
  const round = () => api.runs.filter((run) => run.iteration === api.gateIteration);
  const pendingGates = () => {
    const commit = round().at(-1)?.commitSha;
    const done = new Set(
      round()
        .filter((run) => run.commitSha === commit)
        .map((run) => run.agent),
    );
    return GATE_AGENTS.filter((agent) => !done.has(agent));
  };

  function respond(seen: Seen): Response {
    const { method, path, body } = seen;
    if (path === "/me") {
      return json(200, {
        user: { id: PROJECT, email: "ana@acme.com", name: "Ana", status: "active" },
        consoleUrl: "https://app.exemplo.test",
        tenant: {
          id: PROJECT,
          name: "Acme",
          slug: "acme",
          status: "active",
          gateIterationLimit: 3,
          createdAt: "2026-12-01T12:00:00.000Z",
        },
        permissions: [{ permission: "pipeline.execute", projectId: PROJECT }],
      });
    }
    if (path === "/repositories/resolve") return json(200, repository(REPOSITORY, "acme/payments"));
    if (path === `/projects/${PROJECT}`) return json(200, { id: PROJECT, name: "Pagamentos" });
    if (path === `/projects/${PROJECT}/repositories`) {
      return json(200, {
        data: [
          repository(REPOSITORY, "acme/payments"),
          repository(OTHER_REPOSITORY, "acme/checkout"),
        ],
      });
    }
    if (path === `/issues/${KEY}/context`) {
      return json(200, {
        issue: issue(),
        untrustedContent: { description: "Texto do PO.", fields: {}, comments: [] },
        template: null,
        rules: [],
        companyProfile: {},
        projectProfile: {
          testCommand: "pnpm test",
          lintCommand: "pnpm lint",
          typecheckCommand: null,
          buildCommand: null,
          branchConvention: options.branchConvention ?? null,
          commitConvention: "Conventional Commits",
        },
        repository: repository(REPOSITORY, "acme/payments"),
        currentSpec: spec(),
        pendingDelta: delta(),
        pendingFeedback: options.pendingFeedback ?? [],
      });
    }
    if (path === `/repositories/${REPOSITORY}/profile`) {
      return json(200, { source: "project", testCommand: "pnpm test", lintCommand: "pnpm lint" });
    }
    if (path === `/issues/${KEY}/spec`) return json(200, spec());
    if (path === `/issues/${KEY}/spec/versions/1`) return json(200, version);
    if (path === `/issues/${KEY}/status`) {
      return json(200, {
        key: KEY,
        state: api.state,
        checkpoint: null,
        gateIteration: api.gateIteration,
        gateIterationLimit: 3,
        branchName: api.branchName,
        pendingGates: api.state === "quality_check" ? pendingGates() : [],
        lastGateRuns: api.runs,
        nextStep: "…",
        notices: [],
      });
    }
    if (path === `/issues/${KEY}/approvals`) {
      if (body!.checkpoint === "implementation") {
        if (api.state !== "impl_review")
          return apiError(409, "INVALID_TRANSITION", "Estado errado.");
        api.approved = true;
      } else if (body!.checkpoint === "pull_request") {
        if (api.state !== "pr_draft") return apiError(409, "INVALID_TRANSITION", "Estado errado.");
        api.state = "in_code_review";
        api.pullRequest = { ...api.pullRequest!, state: "ready_for_review" };
      } else {
        api.state = "spec_approved";
      }
      return json(200, issue());
    }
    if (path === `/issues/${KEY}/pull-request/context`) {
      const round = api.runs.filter((run) => run.iteration === api.gateIteration);
      return json(200, {
        issue: issue(),
        approved: api.approved,
        approvedCommitSha: round.at(-1)?.commitSha ?? null,
        branchName: api.branchName,
        baseBranch: "main",
        repository: { id: REPOSITORY, fullName: "acme/payments" },
        prStandard: "Título: tipo(CHAVE): resumo",
        prConvention: "Título no imperativo",
        specVersion: 1,
        acceptanceCriteria: version.acceptanceCriteria,
        gateRuns: round,
        pullRequest: api.pullRequest,
      });
    }
    if (path === `/issues/${KEY}/pull-request` && method === "GET") {
      return api.pullRequest
        ? json(200, api.pullRequest)
        : apiError(404, "NOT_FOUND", "Esta tarefa ainda não tem PR.");
    }
    if (path === `/issues/${KEY}/pull-request` && method === "POST") {
      const reused = api.pullRequest !== null;
      api.pullRequest = pullRequestOf(api.pullRequest?.number ?? 7, "draft");
      api.state = "pr_draft";
      return json(reused ? 200 : 201, api.pullRequest);
    }
    if (path === `/issues/${KEY}/transitions`) {
      api.state = body!.to as IssueState;
      if (api.state === "implementing") {
        api.branchName = body!.branchName as string;
        api.gateIteration = 0;
        api.runs = [];
      }
      if (api.state === "quality_check") api.gateIteration += 1;
      return json(200, issue());
    }
    const marking = path.match(/\/plan-tasks\/(T-\d+)$/);
    if (marking) {
      const task = api.tasks.find((item) => item.code === marking[1])!;
      const at = "2026-12-16T13:00:00.000Z";
      if (body!.status === "done") {
        Object.assign(task, {
          status: "done",
          completedAt: at,
          completedCommitSha: body!.commitSha,
        });
      } else Object.assign(task, { revertedAt: at, revertedCommitSha: body!.commitSha });
      return json(200, task);
    }
    if (path === `/issues/${KEY}/gate-runs` && method === "GET") {
      return json(200, { data: api.runs });
    }
    if (path === `/issues/${KEY}/gate-runs`) {
      const run = {
        ...body,
        id: `0190a000-0000-7000-8000-${String(api.runs.length + 100).padStart(12, "0")}`,
        cycle: 1,
        blocking: true,
        createdAt: "2026-12-16T13:00:00.000Z",
      } as unknown as GateRun;
      api.runs = [...api.runs, run];
      if (pendingGates().length === 0) {
        const results = round().map((item) => item.result);
        if (results.includes("error")) api.state = "escalated";
        else if (!results.includes("failed")) api.state = "impl_review";
        else api.state = api.gateIteration >= 3 ? "escalated" : "implementing";
      }
      return json(201, { gateRun: run, issue: issue() });
    }
    return apiError(404, "NOT_FOUND", "Não encontrado.");
  }

  const calls: Seen[] = [];
  const osvCalls: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "api.osv.dev") {
      osvCalls.push(String(init?.body ?? url.pathname));
      if (!options.osv) throw new TypeError("fetch failed");
      return options.osv(input, init);
    }
    const seen: Seen = {
      method: init?.method ?? "GET",
      path: url.pathname.replace(/^\/api/, ""),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      agent: new Headers(init?.headers).get("x-issue-pilot-agent"),
    };
    calls.push(seen);
    const intercepted = options.intercept?.(seen);
    if (intercepted === "network_error") {
      // A gravação aconteceu e a resposta se perdeu.
      respond(seen);
      throw new TypeError("fetch failed");
    }
    return intercepted ?? respond(seen);
  };

  const server = createServer({
    config: {
      apiUrl: "https://app.exemplo.test/api",
      tokenStore: "file",
      configDir: "",
      projectDir: repo.root,
      clientLabel: "notebook-ana",
    },
    fetch: fetchImpl,
    store: { get: async () => TOKEN, set: async () => {}, clear: async () => {} },
    readOrigin: async () => "git@github.com:acme/payments.git",
    sleep: async () => {},
    now: () => Date.UTC(2026, 11, 16, 12),
    ...(options.findExecutable
      ? {
          local: {
            repositoryRoot: async () => repo.root,
            readClaudeMd: async () => "# CLAUDE.md\n",
            findExecutable: options.findExecutable,
            writeClaudeMdDraft: async () => "exists" as const,
          },
        }
      : {}),
    ...(options.runCommand ? { runCommand: options.runCommand } : {}),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(clientTransport);
  cleanup.unshift(() => client.close());

  /** Os arquivos locais como o `save_spec` os grava. */
  const writeSpec = (content = CONTENT) => {
    repo.write(`${SPEC_DIR}/spec.md`, content);
    repo.write(`${SPEC_DIR}/plan.json`, `${JSON.stringify(planJson, null, 2)}\n`);
  };
  writeSpec();

  return {
    ...repo,
    api,
    calls,
    osvCalls,
    writeSpec,
    /** Commit da branch no `origin` local; nulo se ela não foi enviada. */
    remoteHead,
    sent: (method: string, suffix: string) =>
      calls.filter((seen) => seen.method === method && seen.path.endsWith(suffix)),
    async call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: { issueKey: KEY, ...args } });
      const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
      return {
        text: content.map((part) => part.text ?? "").join("\n"),
        isError: result.isError === true,
      };
    },
  };
}
