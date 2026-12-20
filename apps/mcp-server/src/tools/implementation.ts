// Implementação do plano (feature 013; ADR-0017):
// - `start_implementation`: confere estado, repositório, spec local e mudanças sem commit, prepara (ou retoma) a
//   branch da tarefa, leva a tarefa a `implementing` e devolve o que falta fazer.
// - `complete_plan_task`: marca uma tarefa do plano concluída ou revertida, com o commit lido do Git.
// O modelo escreve o código e faz os commits; estado, branch e commit avaliado são destas ferramentas.
import {
  branchHasIssueKey,
  commitShaSchema,
  currentGateIteration,
  GATE_LIMITS,
  GATE_MESSAGES,
  gateReportLines,
  issueKeySchema,
  PLAN_TASK_CHANGES,
  PLAN_TASK_CODE_PATTERN,
  PR_MESSAGES,
  SPEC_MESSAGES,
  type GateRun,
  type Issue,
  type IssueContext,
  type IssueStatus,
  type PlanTask,
  type ProjectProfile,
  type PullRequest,
  type Repository,
} from "@issue-pilot/contracts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApiRequestError } from "../api-client.js";
import { ToolError } from "../messages.js";
import { specDirOf } from "../spec-files.js";
import { agentParam, dataBlock, guarded, text, type ToolDeps } from "./shared.js";
import { filesOf, registeredLocalSpec, repositoryRoot, writeSpecFiles } from "./specs.js";

const issueKey = issueKeySchema.describe("Chave da tarefa no issue tracker (ex. PAG-42).");

/** Convenção usada quando o perfil do projeto não define uma (spec 013). */
export const DEFAULT_BRANCH_CONVENTION = "feat/{issueKey}-{slug}";
const SLUG_MAX = 50;

export function slugOf(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SLUG_MAX)
    .replace(/^-+|-+$/g, "");
}

/** Nome da branch pela convenção; nulo se ela é texto corrido, que só o agente sabe aplicar. */
export function branchFromConvention(
  convention: string | null | undefined,
  issue: { key: string; title: string },
): string | null {
  const name = (convention?.trim() || DEFAULT_BRANCH_CONVENTION)
    .split("{issueKey}")
    .join(issue.key)
    .split("{slug}")
    .join(slugOf(issue.title))
    .replace(/-+$/, "");
  return /[\s{}]/.test(name) ? null : name;
}

/** No máximo estes arquivos no texto de mudanças sem commit. */
const DIRTY_SHOWN = 10;
export const shownFiles = (files: readonly string[]): string[] =>
  files.length > DIRTY_SHOWN
    ? [...files.slice(0, DIRTY_SHOWN), `mais ${files.length - DIRTY_SHOWN}`]
    : [...files];

export function commandLines(profile: ProjectProfile): string[] {
  return (
    [
      ["Comando de teste", profile.testCommand],
      ["Comando de lint", profile.lintCommand],
      ["Comando de typecheck", profile.typecheckCommand],
      ["Comando de build", profile.buildCommand],
    ] as const
  ).map(([label, command]) => `${label}: ${command?.trim() || "(não definido)"}`);
}

const deltaLine = (task: PlanTask) =>
  task.status === "invalidated"
    ? `- [reverter] ${task.code}: ${task.description} (feita em ${task.completedCommitSha ?? "commit desconhecido"})`
    : `- [implementar] ${task.code}: ${task.description} (${task.coversAcceptanceCriteria.join(", ")}) Testes: ${task.expectedTests ?? "não informados"}`;

/** O que não passou na última iteração registrada, no commit que contou: é o que a correção precisa tratar. */
function lastFailures(runs: readonly GateRun[]): GateRun[] {
  const last = runs.at(-1);
  return runs.filter(
    (run) =>
      run.iteration === last?.iteration &&
      run.commitSha === last.commitSha &&
      run.result !== "passed",
  );
}

/** A branch da tarefa é a que está aberta? */
export async function assertTaskBranch(
  deps: ToolDeps,
  root: string,
  status: IssueStatus,
): Promise<void> {
  if (status.branchName && (await deps.git.currentBranch(root)) !== status.branchName) {
    throw new ToolError(GATE_MESSAGES.wrongBranch(status.branchName));
  }
}

/**
 * A spec foi escrita para o repositório local? Se não, o texto cita o certo (P7). Repositório que não existe mais
 * no projeto (desvinculado e vinculado de novo) não barra, como no servidor.
 */
async function assertSpecRepository(
  deps: ToolDeps,
  token: string,
  context: IssueContext,
): Promise<void> {
  const { currentSpec: spec, repository } = context;
  if (!spec || spec.current.repositoryId === repository.id) return;
  const listed = await deps.api.request<{ data: Repository[] }>(
    "GET",
    `/projects/${repository.projectId}/repositories`,
    { token },
  );
  const expected = listed.data.find((item) => item.id === spec.current.repositoryId);
  if (expected) {
    throw new ToolError(
      GATE_MESSAGES.otherRepository(spec.currentVersion, context.issue.key, expected.fullName),
    );
  }
}

/** Em `in_code_review`: há um pedido do revisor esperando o delta, ou o PR está em `changes_requested`. */
async function assertChangesRequested(
  deps: ToolDeps,
  token: string,
  context: IssueContext,
): Promise<void> {
  const key = context.issue.key;
  if ((context.pendingFeedback ?? []).some((item) => item.source === "reviewer")) return;
  const pullRequest = await deps.api
    .request<PullRequest>("GET", `/issues/${key}/pull-request`, { token })
    .catch((error: unknown) => {
      if (error instanceof ApiRequestError && error.status === 404) return null;
      throw error;
    });
  if (pullRequest?.state !== "changes_requested") {
    throw new ToolError(PR_MESSAGES.noChangesRequested(key));
  }
}

export function registerImplementationTools(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    "start_implementation",
    {
      description:
        "Prepara a implementação de uma tarefa: confere o estado, a spec local e as mudanças sem commit, cria ou abre a branch dedicada e leva a tarefa a implementing (também da revisão do PR, quando o revisor pediu mudanças). Devolve as tarefas do plano a executar, os comandos do projeto e o que falhou na última iteração dos quality gates. Com os gates já abertos, só abre a branch e manda retomá-los.",
      inputSchema: {
        issueKey,
        branchName: z
          .string()
          .min(1)
          .max(GATE_LIMITS.branchName)
          .optional()
          .describe(
            "Nome da branch, pela convenção do projeto, com a chave da tarefa. Só vale na primeira implementação; depois a tarefa usa sempre a mesma branch.",
          ),
      },
    },
    ({ issueKey: key, branchName }) =>
      guarded(deps, "pipeline", async () => {
        const { token, repository } = await deps.session.require("pipeline");
        const root = await repositoryRoot(deps);
        // Sempre relido: o estado e o delta mudam entre uma execução e outra.
        const context = await deps.api.request<IssueContext>("GET", `/issues/${key}/context`, {
          token,
          query: { repositoryId: repository!.repositoryId, pluginVersion: deps.pluginVersion },
        });
        deps.contexts.set(token, repository!.repositoryId, key, context);
        const { issue } = context;
        const states = ["spec_approved", "implementing", "escalated", "quality_check"];
        if (issue.state === "in_code_review") {
          // Da revisão, só depois de o revisor pedir mudanças (feature 014): conferido antes de mexer na
          // branch. O servidor confere de novo na transição.
          await assertChangesRequested(deps, token, context);
        } else if (!states.includes(issue.state)) {
          throw new ToolError(GATE_MESSAGES.wrongState);
        }
        await assertSpecRepository(deps, token, context);

        // Os arquivos locais precisam ser a versão atual da spec (ADR-0003): é ela que será implementada.
        const registered = await registeredLocalSpec(deps, token, root, key);
        const currentVersion = context.currentSpec?.currentVersion ?? registered.version;
        if (registered.version !== currentVersion) {
          throw new ToolError(SPEC_MESSAGES.localDiverged(currentVersion));
        }
        const dirty = await deps.git.dirtyFiles(root, specDirOf(key));
        if (dirty.length > 0) throw new ToolError(GATE_MESSAGES.dirtyOnStart(shownFiles(dirty)));

        const branch = await openBranch(deps, root, context, branchName);
        // A troca de branch pode trazer a spec de um commit antigo: vale a versão registrada, que entra no
        // próximo commit do implementer.
        await writeSpecFiles(deps, root, key, filesOf(registered));

        // Antes da transição, que abre um ciclo novo e tira do status o que falhou no anterior.
        const status = await deps.api.request<IssueStatus>("GET", `/issues/${key}/status`, {
          token,
        });
        if (issue.state === "quality_check") {
          return text(
            `Os quality gates de ${key} já estão abertos na branch ${branch}. Não implemente nada: chame start_quality_gates para retomá-los.`,
          );
        }
        let gateIteration = issue.gateIteration ?? 0;
        if (issue.state !== "implementing") {
          const moved = await deps.api.request<Issue>("POST", `/issues/${key}/transitions`, {
            token,
            body: {
              to: "implementing",
              repositoryId: repository!.repositoryId,
              branchName: branch,
            },
          });
          deps.contexts.updateState(moved);
          gateIteration = moved.gateIteration ?? 0;
        }

        // O revisor pediu mudanças e o pedido aceito ainda não virou versão da spec (feature 014, P1): quem
        // escreve o delta é o `spec-writer`, antes de qualquer código. O servidor não abre os gates sem ele.
        const review = (context.pendingFeedback ?? []).find((item) => item.source === "reviewer");
        if (review) {
          return text(
            [
              PR_MESSAGES.reviewerDeltaPending(review.reviewerLogin ?? "", key),
              `Branch: ${branch}`,
              `Não implemente nada ainda: delegue ao spec-writer a nova versão da spec com o delta do feedback ${review.id} (ele aparece no get_issue_context) e chame start_implementation de novo.`,
            ].join("\n\n"),
          );
        }

        const limit = status.gateIterationLimit ?? 0;
        const delta = context.pendingDelta;
        const failures = lastFailures(status.lastGateRuns ?? []);
        return text(
          [
            ...(delta.length > 0 ? [GATE_MESSAGES.started(delta.length, branch)] : []),
            `Branch: ${branch}\nIteração em curso: ${currentGateIteration("implementing", gateIteration)} de ${limit}`,
            delta.length > 0
              ? dataBlock("delta", "Tarefas do plano a executar, em ordem", delta.map(deltaLine))
              : "Nenhuma tarefa do plano a executar: corrija só o que os quality gates apontaram.",
            ...(failures.length > 0
              ? [
                  dataBlock(
                    "gates-que-falharam",
                    "O que não passou na última iteração dos quality gates",
                    gateReportLines(failures),
                  ),
                ]
              : []),
            dataBlock(
              "criterios",
              `Critérios de aceite da spec v${currentVersion}`,
              registered.acceptanceCriteria.map((item) => `${item.code}: ${item.text}`),
            ),
            dataBlock("comandos", "Comandos e convenções do projeto", [
              ...commandLines(context.projectProfile),
              `Convenção de commit: ${context.projectProfile.commitConvention?.trim() || "(não definida)"}`,
            ]),
            `A spec completa está em ${specDirOf(key)}spec.md. Os arquivos dessa pasta ainda sem commit entram no primeiro commit da branch.`,
          ].join("\n\n"),
        );
      }),
  );

  server.registerTool(
    "complete_plan_task",
    {
      description:
        "Marca uma tarefa do plano depois do commit dela: `done` (implementada) ou `reverted` (tarefa invalidada cujo código foi revertido). O commit é o atual da branch, ou o informado.",
      inputSchema: {
        issueKey,
        code: z
          .string()
          .regex(new RegExp(PLAN_TASK_CODE_PATTERN))
          .describe("Código da tarefa do plano (ex. T-1)."),
        status: z
          .enum(PLAN_TASK_CHANGES)
          .describe("`done` para implementada; `reverted` para revertida."),
        commitSha: commitShaSchema
          .optional()
          .describe("Commit da tarefa, se não for o último da branch."),
        ...agentParam,
      },
    },
    ({ issueKey: key, code, status, commitSha, agent }) =>
      guarded(deps, "pipeline", async () => {
        const { token } = await deps.session.require("pipeline");
        const root = await repositoryRoot(deps);
        const current = await deps.api.request<IssueStatus>("GET", `/issues/${key}/status`, {
          token,
        });
        await assertTaskBranch(deps, root, current);
        const commit = commitSha
          ? await deps.git.resolveCommit(root, commitSha)
          : await deps.git.head(root);
        if (!commit) throw new ToolError(GATE_MESSAGES.unknownCommit(commitSha ?? "HEAD"));
        await deps.api.request<PlanTask>("PATCH", `/issues/${key}/plan-tasks/${code}`, {
          token,
          agent,
          body: { status, commitSha: commit },
        });
        // O delta mudou: o contexto guardado não serve mais.
        deps.contexts.forget(key);
        const short = commit.slice(0, 7);
        return text(
          status === "done"
            ? GATE_MESSAGES.taskDone(code, short)
            : GATE_MESSAGES.taskReverted(code, short),
        );
      }),
  );
}

/** Abre a branch da tarefa, criando-a a partir do branch padrão na primeira implementação. */
async function openBranch(
  deps: ToolDeps,
  root: string,
  context: IssueContext,
  suggested: string | undefined,
): Promise<string> {
  const { issue, repository, projectProfile } = context;
  // A tarefa já tem branch: é sempre a mesma, e ela precisa estar nesta cópia (criar outra vazia perderia o
  // que já foi feito).
  if (issue.branchName) {
    if (!(await deps.git.branchExists(root, issue.branchName))) {
      throw new ToolError(GATE_MESSAGES.branchMissing(issue.branchName));
    }
    if ((await deps.git.currentBranch(root)) !== issue.branchName) {
      await deps.git.switchTo(root, issue.branchName);
    }
    return issue.branchName;
  }
  const name = suggested ?? branchFromConvention(projectProfile.branchConvention, issue);
  if (!name) {
    throw new ToolError(
      [
        "A convenção de branch do projeto é um texto livre. Chame start_implementation de novo com branchName, seguindo a convenção e incluindo a chave da tarefa.",
        dataBlock("convencao", "Convenção de branch", [projectProfile.branchConvention ?? ""]),
      ].join("\n"),
    );
  }
  const valid =
    name !== repository.defaultBranch &&
    branchHasIssueKey(name, issue.key) &&
    (await deps.git.isValidBranchName(root, name));
  if (!valid) throw new ToolError(GATE_MESSAGES.invalidBranch(name, issue.key));
  // Já existe quando uma execução anterior a criou e a transição foi recusada.
  if (await deps.git.branchExists(root, name)) {
    if ((await deps.git.currentBranch(root)) !== name) await deps.git.switchTo(root, name);
    return name;
  }
  const base = await deps.git.baseRef(root, repository.defaultBranch);
  if (!base) throw new ToolError(GATE_MESSAGES.baseMissing(repository.defaultBranch));
  await deps.git.createBranch(root, name, base);
  return name;
}
