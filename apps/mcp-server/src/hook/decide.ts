// Decisão do hook `PreToolUse` (feature 013, Q11): barra o push e a abertura de PR da branch de uma tarefa
// enquanto os quality gates não passaram. A tarefa é achada pela chave no nome da branch e confirmada pelo
// servidor; qualquer outra branch passa.
import {
  branchHasIssueKey,
  currentGateIteration,
  GATE_MESSAGES,
  type IssueState,
} from "@issue-pilot/contracts";
import { ApiRequestError } from "../api-client.js";
import { findPublications, type Publication } from "./command.js";

export interface HookDeps {
  /** Nula com o HEAD solto ou fora de um repositório. */
  currentBranch(dir: string): Promise<string | null>;
  localBranches(dir: string): Promise<string[]>;
  /** A spec da tarefa está neste repositório (`.issue-pilot/specs/<chave>/`)? */
  hasLocalSpec(dir: string, issueKey: string): Promise<boolean>;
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

/** Chaves de tarefa que o nome da branch pode conter (`ana/pag-42-pix` → `PAG-42`). */
function issueKeysIn(branch: string): string[] {
  const candidates = branch.toUpperCase().match(/[A-Z][A-Z0-9_]+-[0-9]+/g) ?? [];
  return [...new Set(candidates)].filter((key) => branchHasIssueKey(branch, key));
}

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
    ? ((await deps.currentBranch(publication.dir)) ?? (await deps.currentBranch(cwd)))
    : null;
  return [...new Set([...named, ...(current ? [current] : [])])];
}

/** O motivo do bloqueio, ou `null` para deixar o comando rodar. */
export async function decideHook(input: unknown, deps: HookDeps): Promise<string | null> {
  const call = input as {
    cwd?: unknown;
    tool_name?: unknown;
    tool_input?: { command?: unknown };
  } | null;
  const command = call?.tool_input?.command;
  if (typeof command !== "string" || !SHELL_TOOLS.has(String(call?.tool_name))) return null;
  const cwd = typeof call?.cwd === "string" ? call.cwd : process.cwd();

  for (const publication of findPublications(command, cwd)) {
    for (const branch of await branchesOf(publication, cwd, deps)) {
      for (const key of issueKeysIn(branch)) {
        let status: Awaited<ReturnType<HookDeps["status"]>>;
        try {
          status = await deps.status(key);
        } catch (error) {
          // O servidor respondeu que a tarefa não existe (ou não é do dev): a branch não é da pipeline.
          if (error instanceof ApiRequestError && error.status === 404) continue;
          // Sem resposta não dá para saber se os gates passaram. Só barra se a spec está aqui, que é o sinal
          // de que a branch é mesmo de uma tarefa do Issue-Pilot.
          if (
            (await deps.hasLocalSpec(publication.dir, key)) ||
            (await deps.hasLocalSpec(cwd, key))
          )
            return GATE_MESSAGES.pushUnverified(key);
          continue;
        }
        if (status.branchName !== branch || RELEASED.includes(status.state)) continue;
        return GATE_MESSAGES.pushBlocked(
          currentGateIteration(status.state, status.gateIteration ?? 0),
        );
      }
    }
  }
  return null;
}
