// Quality gates (feature 013; ADR-0017):
// - `start_quality_gates`: abre a iteração (ou a retoma) e diz o commit avaliado, a base e os gates que faltam.
// - `run_security_scan`: segredos e dependências vulneráveis da branch, já classificados (P6, P10).
// - `record_gate_result`: registra o resultado de um gate; o servidor decide com o quarto. No `security-auditor`,
//   confere o resultado com a verificação do mesmo commit, e a roda se ela ainda não rodou.
// Commit, iteração e versão da spec são lidos aqui, nunca informados pelo modelo que roda o gate.
import {
  currentGateIteration,
  GATE_AGENTS,
  GATE_FINDING_SEVERITIES,
  GATE_LIMITS,
  GATE_MESSAGES,
  GATE_RESULTS,
  gateAgentName,
  gateFindingInputSchema,
  gateReportLines,
  gateRunSummary,
  issueKeySchema,
  type AgentName,
  type GateAgent,
  type GateRun,
  type GateRunList,
  type GateRunRecorded,
  type Issue,
  type IssueState,
  type IssueStatus,
  type RepositoryProfile,
  type Spec,
} from "@issue-pilot/contracts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApiRequestError, ApiUnavailableError } from "../api-client.js";
import { ToolError } from "../messages.js";
import {
  runSecurityScan,
  type SecurityScanResult,
  withScanFindings,
  withScanProblems,
} from "../security-scan.js";
import { assertTaskBranch, commandLines, shownFiles } from "./implementation.js";
import { dataBlock, guarded, text, type ToolDeps } from "./shared.js";
import { repositoryRoot } from "./specs.js";

const issueKey = issueKeySchema.describe("Chave da tarefa no issue tracker (ex. PAG-42).");

const GATE_NAMES = GATE_AGENTS.map(gateAgentName) as [string, ...string[]];
const gateOf = (name: string): GateAgent =>
  GATE_AGENTS.find((agent) => gateAgentName(agent) === name)!;

/** O commit avaliado: o atual da branch, com a pasta limpa (o que não está no commit não seria avaliado). */
async function evaluatedCommit(deps: ToolDeps, root: string): Promise<string> {
  const dirty = await deps.git.dirtyFiles(root);
  if (dirty.length > 0) throw new ToolError(GATE_MESSAGES.dirtyOnGates(shownFiles(dirty)));
  const commit = await deps.git.head(root);
  if (!commit) throw new ToolError(GATE_MESSAGES.unknownCommit("HEAD"));
  return commit;
}

const readStatus = (deps: ToolDeps, token: string, key: string) =>
  deps.api.request<IssueStatus>("GET", `/issues/${key}/status`, { token });

/** Commit em que a branch saiu do branch padrão. */
async function baseCommit(deps: ToolDeps, root: string, defaultBranch: string): Promise<string> {
  const ref = await deps.git.baseRef(root, defaultBranch);
  const base = ref ? await deps.git.mergeBase(root, ref) : null;
  if (!base) throw new ToolError(GATE_MESSAGES.baseMissing(defaultBranch));
  return base;
}

/** Gates sem resultado para este commit na iteração aberta: um commit novo faz os quatro rodarem de novo. */
function gatesToRun(status: IssueStatus, commit: string): GateAgent[] {
  const recorded = new Set(
    (status.lastGateRuns ?? [])
      .filter((run) => run.iteration === status.gateIteration && run.commitSha === commit)
      .map((run) => run.agent),
  );
  return GATE_AGENTS.filter((agent) => !recorded.has(agent));
}

/** O que o dev vê depois de um resultado: o do gate e, se ele fechou a iteração, a decisão do servidor. */
function recordedText(input: {
  key: string;
  run: GateRun;
  state: IssueState;
  /** Resultados da iteração, com este. */
  round: readonly GateRun[];
  limit: number;
}): string {
  const { key, run, state, round, limit } = input;
  const own =
    run.result === "passed"
      ? GATE_MESSAGES.gatePassed(run.agent)
      : dataBlock("resultado-do-gate", "Resultado registrado", gateReportLines([run]));
  if (state === "quality_check") return own;
  const decision: string[] = [];
  if (state === "impl_review") decision.push(GATE_MESSAGES.readyForReview(key));
  const broken = round.findLast((item) => item.result === "error");
  if (state === "escalated" && broken) {
    // Como nas falhas abaixo, o resumo é texto de um modelo: vai num bloco de dados.
    decision.push(
      dataBlock("gate-com-erro", "Quality gate que não pôde rodar", [
        GATE_MESSAGES.escalatedByError(broken.agent, gateRunSummary(broken), key),
      ]),
    );
  } else if (state === "escalated") {
    decision.push(GATE_MESSAGES.escalated(limit, key));
  }
  if (state === "implementing") {
    decision.push(
      // O resumo é texto de um modelo sobre o código do dev: vai num bloco de dados.
      dataBlock(
        "gates-que-falharam",
        "Quality gates que falharam",
        round
          .filter((item) => item.result === "failed")
          .map((item) =>
            GATE_MESSAGES.gateFailed(
              item.agent,
              gateRunSummary(item),
              currentGateIteration("implementing", item.iteration),
              limit,
            ),
          ),
      ),
    );
  }
  return [own, `Estado: ${state}`, ...decision].join("\n");
}

export function registerGateTools(server: McpServer, deps: ToolDeps): void {
  /** Quando cada iteração foi aberta neste processo: o começo aproximado de cada gate. */
  const openedAt = new Map<string, number>();
  /** Última verificação de segurança de cada tarefa neste processo, com o commit verificado. */
  const lastScan = new Map<string, { commit: string; scan: SecurityScanResult }>();

  async function scanCommit(
    key: string,
    root: string,
    commit: string,
    defaultBranch: string,
  ): Promise<SecurityScanResult> {
    const scan = await runSecurityScan({
      git: deps.git,
      runCommand: deps.runCommand,
      osv: deps.osv,
      root,
      base: await baseCommit(deps, root, defaultBranch),
    });
    lastScan.set(key, { commit, scan });
    return scan;
  }

  server.registerTool(
    "start_quality_gates",
    {
      description:
        "Abre a próxima iteração dos quality gates (implementing → quality_check) ou retoma a que já está aberta. Exige tudo no commit e a branch da tarefa aberta. Devolve o commit avaliado, a base da comparação, os comandos do projeto, os critérios de aceite e os gates que faltam rodar.",
      inputSchema: { issueKey },
    },
    ({ issueKey: key }) =>
      guarded(deps, "pipeline", async () => {
        const { token, repository } = await deps.session.require("pipeline");
        const root = await repositoryRoot(deps);
        let status = await readStatus(deps, token, key);
        const resuming = status.state === "quality_check";
        if (!resuming && status.state !== "implementing") {
          throw new ToolError(GATE_MESSAGES.wrongState);
        }
        await assertTaskBranch(deps, root, status);
        const commit = await evaluatedCommit(deps, root);
        // Não usa o contexto da tarefa, que a relê no issue tracker: com o Jira fora do ar, quem já implementou
        // continua podendo rodar os gates.
        const spec = await deps.api.request<Spec>("GET", `/issues/${key}/spec`, { token });
        const profile = await deps.api.request<RepositoryProfile>(
          "GET",
          `/repositories/${repository!.repositoryId}/profile`,
          { token },
        );
        const base = await baseCommit(deps, root, repository!.defaultBranch);
        if (!resuming) {
          const moved = await deps.api.request<Issue>("POST", `/issues/${key}/transitions`, {
            token,
            agent: "implementer",
            body: { to: "quality_check" },
          });
          status = { ...status, state: moved.state, gateIteration: moved.gateIteration };
        }
        deps.contexts.forget(key);
        const iteration = status.gateIteration ?? 1;
        const limit = status.gateIterationLimit ?? 0;
        openedAt.set(`${key}:${iteration}:${commit}`, deps.now());
        return text(
          [
            resuming
              ? GATE_MESSAGES.resuming(iteration, limit)
              : GATE_MESSAGES.running(iteration, limit),
            [
              `Commit avaliado: ${commit}`,
              `Base da comparação: ${base}`,
              `Gates a rodar: ${gatesToRun(status, commit).map(gateAgentName).join(", ")}`,
            ].join("\n"),
            dataBlock("comandos", "Comandos do projeto", commandLines(profile)),
            dataBlock(
              "criterios",
              `Critérios de aceite da spec v${spec.currentVersion}`,
              spec.current.acceptanceCriteria.map((item) => `${item.code}: ${item.text}`),
            ),
          ].join("\n\n"),
        );
      }),
  );

  server.registerTool(
    "run_security_scan",
    {
      description:
        "Roda na máquina do dev a verificação de segredos (nos commits da branch) e de vulnerabilidades (nas dependências que a branch mudou, comparando com o branch padrão) e devolve os achados já classificados. Não precisa de nada instalado; usa o gitleaks e o osv-scanner se existirem. Não registra o gate: quem registra é o security-auditor, com record_gate_result.",
      inputSchema: { issueKey },
    },
    ({ issueKey: key }) =>
      guarded(deps, "pipeline", async () => {
        const { token, repository } = await deps.session.require("pipeline");
        const root = await repositoryRoot(deps);
        await assertTaskBranch(deps, root, await readStatus(deps, token, key));
        const commit = await evaluatedCommit(deps, root);
        const scan = await scanCommit(key, root, commit, repository!.defaultBranch);
        const semgrep = await deps.local.findExecutable("semgrep", root);
        return text(
          [
            `Resultado das ferramentas: ${scan.result}`,
            ...scan.problems,
            ...scan.notes,
            `Semgrep: ${semgrep ? "instalado" : "não instalado"}`,
            scan.findings.length > 0
              ? dataBlock(
                  "achados",
                  "Achados das ferramentas",
                  scan.findings.map(
                    (finding) =>
                      `[${finding.severity}] ${finding.file ? `${finding.file}:${finding.line ?? 1} ` : ""}${finding.message}`,
                  ),
                )
              : "Nenhum achado das ferramentas.",
          ].join("\n"),
        );
      }),
  );

  server.registerTool(
    "record_gate_result",
    {
      description:
        "Registra o resultado de um quality gate da iteração aberta. `passed`, `failed` ou `error` (o gate não pôde rodar, ex. serviço fora do ar). Resumo e achados levam só referência (arquivo:linha, nome do teste), nunca trecho de código. Com os quatro gates registrados, o servidor decide o estado da tarefa.",
      inputSchema: {
        issueKey,
        gate: z.enum(GATE_NAMES).describe("O gate que rodou."),
        result: z.enum(GATE_RESULTS),
        summary: z
          .string()
          .min(1)
          .max(GATE_LIMITS.summary)
          .describe("O resultado em uma ou duas frases, sem código."),
        findings: z
          .array(gateFindingInputSchema)
          .max(GATE_LIMITS.findings)
          .default([])
          .describe(
            `Achados, com severidade (${GATE_FINDING_SEVERITIES.join(", ")}). No acceptance-verifier, um item por critério de aceite, com acceptanceCriterion e evidence (nulo se não há evidência).`,
          ),
      },
    },
    ({ issueKey: key, gate, result, summary, findings }) =>
      guarded(deps, "pipeline", async () => {
        const { token, repository } = await deps.session.require("pipeline");
        const root = await repositoryRoot(deps);
        const status = await readStatus(deps, token, key);
        await assertTaskBranch(deps, root, status);
        const commit = await evaluatedCommit(deps, root);
        let scan: SecurityScanResult | null = null;
        if (gate === "security-auditor") {
          const last = lastScan.get(key);
          if (last?.commit === commit) scan = last.scan;
          // O agente pulou a verificação, ou o servidor reiniciou: sem ela, o gate só pode terminar em `error`.
          else if (result !== "error") {
            scan = await scanCommit(key, root, commit, repository!.defaultBranch);
          }
        }
        // As ferramentas reprovaram ou não terminaram: o gate tem o mesmo resultado (P3, P10).
        if (scan && scan.result !== "passed" && scan.result !== result) {
          throw new ToolError(GATE_MESSAGES.scanContradiction(scan.result));
        }
        const spec = await deps.api.request<Spec>("GET", `/issues/${key}/spec`, { token });
        const agent = gateOf(gate);
        const iteration = Math.max(1, status.gateIteration ?? 1);
        const finishedAt = deps.now();
        const opened = openedAt.get(`${key}:${iteration}:${commit}`) ?? finishedAt;
        // O relógio da máquina pode ter sido atrasado no meio dos gates.
        const startedAt = Math.min(opened, finishedAt);

        const roundOf = async () =>
          (
            await deps.api.request<GateRunList>("GET", `/issues/${key}/gate-runs`, {
              token,
              query: { iteration },
            })
          ).data.filter((run) => run.commitSha === commit && run.iteration === iteration);

        let run: GateRun;
        let state: IssueState;
        try {
          const recorded = await deps.api.request<GateRunRecorded>(
            "POST",
            `/issues/${key}/gate-runs`,
            {
              token,
              agent: gate as AgentName,
              body: {
                specVersion: spec.currentVersion,
                iteration,
                agent,
                result,
                summary: scan ? withScanProblems(summary, scan, GATE_LIMITS.summary) : summary,
                findings: scan ? withScanFindings(findings, scan, GATE_LIMITS.findings) : findings,
                commitSha: commit,
                startedAt: new Date(startedAt).toISOString(),
                finishedAt: new Date(finishedAt).toISOString(),
              },
            },
          );
          run = recorded.gateRun;
          state = recorded.issue.state;
        } catch (error) {
          // A resposta não chegou, ou chegou a recusa de uma nova tentativa porque a primeira já tinha gravado:
          // se o servidor tem este mesmo resultado, o trabalho está feito.
          const maybeRecorded =
            error instanceof ApiUnavailableError ||
            (error instanceof ApiRequestError && error.status === 409);
          if (!maybeRecorded) throw error;
          const saved = (await roundOf().catch(() => [])).find(
            (item) => item.agent === agent && item.result === result,
          );
          if (!saved) throw error;
          run = saved;
          state = (await readStatus(deps, token, key)).state;
        }
        deps.contexts.forget(key);
        return text(
          recordedText({
            key,
            run,
            state,
            round: state === "quality_check" ? [run] : await roundOf(),
            limit: status.gateIterationLimit ?? 0,
          }),
        );
      }),
  );
}
