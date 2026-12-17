// Decisão do hook `PreToolUse` (feature 013, Q11): barra o push e a abertura de PR da branch de uma tarefa
// enquanto os quality gates não passaram. A tarefa é achada pela chave no nome da branch e confirmada pelo
// servidor; qualquer outra branch passa.
import {
  branchHasIssueKey,
  currentGateIteration,
  GATE_MESSAGES,
  issueKeySchema,
  type IssueState,
} from "@issue-pilot/contracts";
import { ApiRequestError } from "../api-client.js";
import { findPublications, type Publication } from "./command.js";

/**
 * Prazos do programa do hook: cada leitura do Git, e a consulta inteira ao servidor (cofre e API). Com o que corre ao
 * mesmo tempo aqui, a soma fica abaixo dos 15 s de hooks.json: estourou, o Claude Code deixa o comando rodar.
 */
export const HOOK_DEADLINES_MS = { git: 2_500, status: 8_000 } as const;

export interface HookDeps {
  /** Nula com o HEAD solto ou fora de um repositório. */
  currentBranch(dir: string): Promise<string | null>;
  localBranches(dir: string): Promise<string[]>;
  /** A spec da tarefa está neste repositório (`.issue-pilot/specs/<chave>/`), na pasta ou na branch? */
  hasLocalSpec(dir: string, issueKey: string, branch: string): Promise<boolean>;
  /** `GET /issues/{issueKey}/status`; lança sem login, sem resposta ou com recusa. */
  status(issueKey: string): Promise<{
    state: IssueState;
    gateIteration?: number;
    branchName?: string | null;
  }>;
}

/** Depois do checkpoint 2 a branch pode subir: os gates do commit avaliado passaram. */
const RELEASED: readonly IssueState[] = ["impl_review", "pr_draft", "in_code_review", "done"];

const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

/** Ferramentas de um MCP server do GitHub que publicam, e o campo com a branch (também em hooks.json). */
const GITHUB_TOOLS: Record<string, string> = {
  create_pull_request: "head",
  push_files: "branch",
  create_or_update_file: "branch",
  delete_file: "branch",
};

/**
 * Chaves de tarefa que o nome da branch pode conter (`ana/pag-42-pix` → `PAG-42`). O sublinhado vale na chave do
 * projeto e também separa palavras: `feat_PAG-42` pode ser `FEAT_PAG-42` ou `PAG-42`, e o servidor diz qual existe.
 */
function issueKeysIn(branch: string): string[] {
  const candidates = (branch.toUpperCase().match(/[A-Z0-9_]+-[0-9]+/g) ?? []).flatMap((match) => {
    const parts = match.split("_");
    return parts.map((_, index) => parts.slice(index).join("_"));
  });
  return [...new Set(candidates)].filter(
    (key) => issueKeySchema.safeParse(key).success && branchHasIssueKey(branch, key),
  );
}

/** A pasta do comando e a da sessão, sem repetir. */
const foldersOf = (dir: string, cwd: string) => [...new Set([dir, cwd])];

async function branchesOf(
  publication: Publication,
  cwd: string,
  deps: HookDeps,
): Promise<string[]> {
  if (publication.all) return deps.localBranches(publication.dir);
  const named = publication.refs.filter((ref) => ref !== "HEAD");
  const usesCurrent = publication.refs.length === 0 || publication.refs.includes("HEAD");
  // Pasta que não deu para resolver (`cd "$REPO"`): vale a da sessão.
  const current = usesCurrent
    ? (
        await Promise.all(foldersOf(publication.dir, cwd).map((dir) => deps.currentBranch(dir)))
      ).find((branch) => branch !== null)
    : null;
  return [...new Set([...named, ...(current ? [current] : [])])];
}

/** O que a chamada publica; vazio se não é push nem abertura de PR. */
function publicationsOf(tool: string, input: Record<string, unknown>, cwd: string): Publication[] {
  if (SHELL_TOOLS.has(tool)) {
    if (typeof input.command !== "string") return [];
    return findPublications(input.command, cwd, tool === "PowerShell" ? "powershell" : "bash");
  }
  const field = tool.startsWith("mcp__") ? GITHUB_TOOLS[tool.split("__").at(-1)!] : undefined;
  const branch = field ? input[field] : undefined;
  if (typeof branch !== "string" || !branch) return [];
  // `dono:branch` num fork.
  return [{ dir: cwd, refs: [branch.split(":").at(-1)!], all: false }];
}

/** O motivo do bloqueio, ou `null` para deixar a chamada seguir. */
export async function decideHook(input: unknown, deps: HookDeps): Promise<string | null> {
  const call = input as { cwd?: unknown; tool_name?: unknown; tool_input?: unknown } | null;
  const toolInput = (call?.tool_input ?? {}) as Record<string, unknown>;
  const cwd = typeof call?.cwd === "string" ? call.cwd : process.cwd();

  const publications = publicationsOf(String(call?.tool_name), toolInput, cwd);
  const targets = (
    await Promise.all(
      publications.map(async (publication) =>
        (await branchesOf(publication, cwd, deps)).flatMap((branch) =>
          issueKeysIn(branch).map((key) => ({ key, branch, dir: publication.dir })),
        ),
      ),
    )
  ).flat();

  // Todas ao mesmo tempo, uma consulta por tarefa: em fila, várias branches passariam do prazo do hook, e o
  // Claude Code deixaria o comando rodar.
  const statuses = new Map<string, ReturnType<HookDeps["status"]>>();
  const statusOf = (key: string) => {
    const asked = statuses.get(key) ?? deps.status(key);
    statuses.set(key, asked);
    return asked;
  };
  const reasons = await Promise.all(
    targets.map(async ({ key, branch, dir }): Promise<string | null> => {
      // Começa já, junto com a consulta: uma depois da outra passaria do prazo.
      const localSpec = Promise.all(
        foldersOf(dir, cwd).map((folder) => deps.hasLocalSpec(folder, key, branch)),
      ).then(
        (found) => found.includes(true),
        () => false,
      );
      let status: Awaited<ReturnType<HookDeps["status"]>>;
      try {
        status = await statusOf(key);
      } catch (error) {
        // O servidor respondeu que a tarefa não existe (ou não é do dev): a branch não é da pipeline.
        if (error instanceof ApiRequestError && error.status === 404) return null;
        // Sem resposta não dá para saber se os gates passaram. Só barra se a spec está aqui, que é o sinal de
        // que a branch é mesmo de uma tarefa do Issue-Pilot.
        return (await localSpec) ? GATE_MESSAGES.pushUnverified(key) : null;
      }
      if (status.branchName !== branch || RELEASED.includes(status.state)) return null;
      return GATE_MESSAGES.pushBlocked(
        currentGateIteration(status.state, status.gateIteration ?? 0),
      );
    }),
  );
  return reasons.find((reason) => reason !== null) ?? null;
}
