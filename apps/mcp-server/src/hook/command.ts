// Acha `git push` e a abertura de PR numa linha de comando (feature 013, Q11). Não é um interpretador de shell:
// cobre as formas que um agente usa. Alias e scripts escapam; a garantia é a conferência do commit na abertura
// do PR, no servidor (ADR-0017).
import path from "node:path";

export interface Publication {
  /** Pasta em que o comando roda. */
  dir: string;
  /** Branches citadas no comando; vazia = a atual. */
  refs: string[];
  /** `--all` ou `--mirror`: todas as branches locais. */
  all: boolean;
}

type Token = { word: string } | { break: true };

/**
 * Corpos de heredoc são dado, não comando. Fica no fim da linha que os abre (`cat <<'EOF' > x`) tudo o que
 * ainda é comando.
 */
function withoutHeredocs(command: string): string {
  const kept: string[] = [];
  let closing: string | null = null;
  for (const line of command.split(/\r?\n/)) {
    if (closing !== null) {
      if (line.trim() === closing) closing = null;
      continue;
    }
    kept.push(line);
    closing = /<<-?\s*(["']?)([A-Za-z_]\w*)\1/.exec(line)?.[2] ?? null;
  }
  return kept.join("\n");
}

/** Palavras do comando, com aspas resolvidas, e as quebras entre um comando e outro. */
function tokenize(command: string): Token[] {
  const tokens: Token[] = [];
  let word = "";
  let started = false;
  let quote: string | null = null;
  const push = () => {
    if (started) tokens.push({ word });
    word = "";
    started = false;
  };
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i]!;
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (char === "#" && !started) {
      // Comentário até o fim da linha.
      while (i + 1 < command.length && command[i + 1] !== "\n") i += 1;
    } else if (/[;|&\n(){}`]/.test(char)) {
      // `$(`: o cifrão solto não é palavra.
      if (word === "$") started = false;
      push();
      tokens.push({ break: true });
    } else if (/\s/.test(char)) {
      push();
    } else {
      word += char;
      started = true;
    }
  }
  push();
  return tokens;
}

function segments(command: string): string[][] {
  const result: string[][] = [[]];
  for (const token of tokenize(withoutHeredocs(command))) {
    if ("break" in token) result.push([]);
    else result.at(-1)!.push(token.word);
  }
  return result.filter((words) => words.length > 0);
}

/** No Windows, o Git Bash escreve `/d/pasta` para `D:\\pasta`. */
const resolveDir = (from: string, to: string) =>
  path.resolve(
    from,
    process.platform === "win32" ? to.replace(/^\/([a-zA-Z])(?=\/|$)/, "$1:/") : to,
  );

const executable = (word: string) =>
  path.win32
    .basename(word)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, "");

/** Opções globais do git que levam o valor na palavra seguinte. */
const GIT_OPTIONS_WITH_VALUE = new Set(["-c", "--git-dir", "--work-tree", "--namespace"]);
/** Opções do `git push` que levam o valor na palavra seguinte. */
const PUSH_OPTIONS_WITH_VALUE = new Set(["-o", "--push-option", "--receive-pack", "--exec"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "powershell", "pwsh", "cmd"]);
const PREFIXES = new Set(["sudo", "command", "env", "exec", "time", "nohup"]);

const branchOf = (ref: string) => ref.replace(/^\+/, "").replace(/^refs\/heads\//, "");

function gitPush(args: readonly string[], cwd: string): Publication | null {
  let dir = cwd;
  let i = 0;
  for (; i < args.length && args[i]!.startsWith("-"); i += 1) {
    const option = args[i]!;
    if (option === "-C") {
      dir = resolveDir(dir, args[i + 1] ?? ".");
      i += 1;
    } else if (GIT_OPTIONS_WITH_VALUE.has(option)) i += 1;
  }
  if (args[i] !== "push") return null;
  const positional: string[] = [];
  let all = false;
  for (i += 1; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--all" || arg === "--branches" || arg === "--mirror") all = true;
    else if (PUSH_OPTIONS_WITH_VALUE.has(arg)) i += 1;
    else if (!arg.startsWith("-")) positional.push(arg);
  }
  // O primeiro é o remoto; os outros, `origem:destino`.
  const refs = positional
    .slice(1)
    .flatMap((spec) => spec.split(":"))
    .map(branchOf)
    .filter(Boolean);
  return { dir, refs, all };
}

function openPullRequest(args: readonly string[], cwd: string): Publication | null {
  const value = (...names: string[]) => {
    for (const [index, arg] of args.entries()) {
      if (names.includes(arg)) return args[index + 1];
      const inline = names.find((name) => name.startsWith("--") && arg.startsWith(`${name}=`));
      if (inline) return arg.slice(inline.length + 1);
    }
    return undefined;
  };
  const creates = args[0] === "pr" && (args[1] === "create" || args[1] === "new");
  // `gh api …/pulls` só cria com método POST, que é o padrão quando há campos.
  const method = value("-X", "--method")?.toUpperCase();
  const fields = args.some((arg) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(arg));
  const viaApi =
    args[0] === "api" &&
    args.some((arg) => /\/pulls\/?$/.test(arg)) &&
    (method ? method === "POST" : fields);
  if (!creates && !viaApi) return null;
  // `--head dono:branch` num fork.
  const head = value("-H", "--head")?.split(":").at(-1);
  return { dir: cwd, refs: head ? [branchOf(head)] : [], all: false };
}

/** Os pushes e aberturas de PR do comando, na ordem. */
export function findPublications(command: string, cwd: string): Publication[] {
  const found: Publication[] = [];
  let dir = cwd;
  for (const words of segments(command)) {
    let start = 0;
    while (
      start < words.length &&
      (PREFIXES.has(words[start]!) || /^[A-Za-z_]\w*=/.test(words[start]!))
    ) {
      start += 1;
    }
    const name = words[start] ? executable(words[start]!) : "";
    const args = words.slice(start + 1);
    if (name === "cd" || name === "set-location" || name === "pushd") {
      if (args[0]) dir = resolveDir(dir, args[0]);
    } else if (name === "git") {
      const push = gitPush(args, dir);
      if (push) found.push(push);
    } else if (name === "gh") {
      const pullRequest = openPullRequest(args, dir);
      if (pullRequest) found.push(pullRequest);
    } else if (SHELLS.has(name)) {
      const inner = args.findIndex((arg) => /^(-c|-lc|-command|\/c)$/i.test(arg));
      if (inner >= 0) found.push(...findPublications(args.slice(inner + 1).join(" "), dir));
    }
  }
  return found;
}
