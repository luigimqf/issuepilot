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

/** No PowerShell (e no `cmd`), `\\` é um caractere comum dos caminhos; o escape é a crase. */
export type Shell = "bash" | "powershell";

/**
 * Corpos de heredoc são dado, não comando. Fica no fim da linha que os abre (`cat <<'EOF' > x`) tudo o que ainda
 * é comando. `<<` entre aspas não abre heredoc, a não ser dentro de `$(…)` (`-m "$(cat <<'EOF' …)"`), e o que não
 * tem a linha de fechamento também não: na dúvida, o texto continua a ser lido como comando.
 */
function withoutHeredocs(command: string): string {
  let kept = "";
  /** O que está aberto: aspas ou `(`. */
  const open: string[] = [];
  let closings: string[] = [];
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i]!;
    const top = open.at(-1);
    if (char === "\n" && closings.length > 0) {
      for (const closing of closings) {
        const body = command.slice(i + 1);
        const end = new RegExp(`^[ \\t]*${closing}[ \\t]*\\r?$`, "m").exec(body);
        if (end) i += end.index + end[0].length + 1;
      }
      closings = [];
      kept += "\n";
      continue;
    }
    kept += char;
    if (top === "'") {
      if (char === "'") open.pop();
    } else if (char === "\\") {
      kept += command[i + 1] ?? "";
      i += 1;
    } else if (top === '"') {
      if (char === '"') open.pop();
      else if (char === "$" && command[i + 1] === "(") {
        kept += "(";
        i += 1;
        open.push("(");
      }
    } else if (char === '"' || char === "'" || char === "(") open.push(char);
    else if (char === ")") open.pop();
    else if (char === "#" && /^$|\s/.test(command[i - 1] ?? "")) {
      // Comentário: um apóstrofo nele não abre aspas.
      const rest = /^[^\n]*/.exec(command.slice(i + 1))![0];
      kept += rest;
      i += rest.length;
    } else if (char === "<" && command[i + 1] === "<") {
      const opening = /^<<(?:<|-?[ \t]*\\?(["']?)([A-Za-z_]\w*)\1)/.exec(command.slice(i));
      if (opening) {
        kept += opening[0].slice(1);
        i += opening[0].length - 1;
        if (opening[2]) closings.push(opening[2]);
      }
    }
  }
  return kept;
}

/** `@'…'@` e `@"…"@`, o texto de várias linhas do PowerShell: vira uma palavra vazia. */
const withoutHereStrings = (command: string) =>
  command.replace(/@(["'])[ \t]*\r?\n(?:[\s\S]*?\r?\n)?\1@/g, "''");

/**
 * Palavras do comando, com aspas resolvidas, e as quebras entre um comando e outro. Redirecionamento (`2>&1`,
 * `> arquivo`) fica de fora: não é argumento, e o arquivo passaria por nome de branch.
 */
function tokenize(command: string, shell: Shell): Token[] {
  const tokens: Token[] = [];
  let word = "";
  let started = false;
  let quote: string | null = null;
  /** Dentro de uma substituição com crases: a próxima fecha, mesmo no fim da linha. */
  let backtick = false;
  /** A próxima palavra é o destino de um redirecionamento. */
  let redirected = false;
  /** Fim de linha logo depois de `i`: quantos caracteres ocupa (0 = não é fim de linha). */
  const newlineAfter = (i: number) => /^\r?\n/.exec(command.slice(i + 1, i + 3))?.[0].length ?? 0;
  const push = () => {
    if (started) {
      if (!redirected) tokens.push({ word });
      redirected = false;
    }
    word = "";
    started = false;
  };
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i]!;
    const next = command[i + 1];
    if (quote) {
      // Aspas com escape dentro de aspas duplas: `\\"` no Bash, crase no PowerShell.
      const escaped =
        quote === '"' &&
        next !== undefined &&
        (shell === "bash" ? char === "\\" && /["\\$`]/.test(next) : char === "`");
      if (escaped) {
        word += next;
        i += 1;
      } else if (char === quote) quote = null;
      else word += char;
      continue;
    }
    // Comando que continua na linha de baixo: `\\` no Bash, crase depois de espaço no PowerShell.
    if (newlineAfter(i) > 0 && (char === "\\" || (char === "`" && !started && !backtick))) {
      i += newlineAfter(i);
      continue;
    }
    // Fora das aspas, só a aspa com escape: `\` antes de outra letra pode ser um caminho do Windows.
    if (shell === "bash" && char === "\\" && (next === '"' || next === "'")) {
      word += next;
      started = true;
      i += 1;
      continue;
    }
    if (char === "`") backtick = !backtick;
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (char === "#" && !started) {
      // Comentário até o fim da linha.
      while (i + 1 < command.length && command[i + 1] !== "\n") i += 1;
    } else if (char === "&" && command[i + 1] === ">") {
      // `&>`: os dois fluxos; o `>` vem a seguir.
      push();
    } else if (char === ">" || char === "<") {
      // O número (ou `*`, no PowerShell) colado antes diz qual fluxo, não é palavra.
      if (/^(?:\d+|\*)$/.test(word)) started = false;
      push();
      redirected = true;
      while (/[<>&|]/.test(command[i + 1] ?? "")) i += 1;
    } else if (/[;|&\n(){}`]/.test(char)) {
      // `$(`: o cifrão solto não é palavra.
      if (word === "$") started = false;
      push();
      redirected = false;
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

function segments(command: string, shell: Shell): string[][] {
  const result: string[][] = [[]];
  const text = shell === "bash" ? withoutHeredocs(command) : withoutHereStrings(command);
  for (const token of tokenize(text, shell)) {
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
const PUSH_OPTIONS_WITH_VALUE = new Set([
  ...["-o", "--push-option", "--receive-pack", "--exec", "--repo"],
]);
const SHELLS: ReadonlyMap<string, Shell> = new Map([
  ...["bash", "sh", "zsh", "dash"].map((name) => [name, "bash"] as const),
  ...["powershell", "pwsh", "cmd"].map((name) => [name, "powershell"] as const),
]);
/**
 * A opção que traz o comando: `-c`, também junto de outras no Bash (`-ec`); `-Command` e as abreviações dele no
 * PowerShell (onde `-exec` é outra coisa); `/c` no `cmd`, que o Git Bash pede como `//c`.
 */
const COMMAND_FLAG: Record<Shell, RegExp> = {
  bash: /^-[a-z]*c$/i,
  powershell: /^(?:-c(?:o(?:m(?:m(?:a(?:nd?)?)?)?)?)?|\/{1,2}[ck])$/i,
};
/** Rodam o texto dos argumentos como comando, no mesmo shell. */
const EVALS = new Set(["eval", "invoke-expression", "iex"]);
/** Programas que rodam outro: o comando é a primeira palavra conhecida depois das opções deles. */
const WRAPPERS = new Set([
  ...["sudo", "command", "env", "exec", "time", "nohup", "timeout", "nice", "ionice", "stdbuf"],
  ...["setsid", "winpty", "xargs"],
]);
/** Palavras do shell antes de um comando (`if ! git push; then`, `do git push`). */
const KEYWORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!"]);
const COMMANDS = new Set(["git", "gh", "cd", "pushd", "set-location", ...SHELLS.keys()]);

/**
 * Nome da branch numa referência. `@` é o HEAD, e o que só o shell resolve (`$BRANCH`, `$(git branch …)`) conta
 * como ele: é o que esses comandos costumam dar, e sem o nome não há outra branch a conferir. `x~1` e `x^` são
 * commits da branch `x`.
 */
const branchOf = (ref: string) => {
  const name = ref
    .replace(/^\+/, "")
    .replace(/^(?:refs\/)?heads\//, "")
    .replace(/[~^].*$/, "");
  return name === "@" || /[$`]/.test(name) ? "HEAD" : name;
};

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
  let tags = false;
  for (i += 1; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--all" || arg === "--branches" || arg === "--mirror") all = true;
    else if (arg === "--tags") tags = true;
    // Apagar uma branch do remoto não publica nada.
    else if (arg === "--delete" || /^-[fnqu]*d[fnqu]*$/.test(arg)) return null;
    else if (PUSH_OPTIONS_WITH_VALUE.has(arg)) i += 1;
    else if (!arg.startsWith("-")) positional.push(arg);
  }
  // O primeiro é o remoto; os outros, `origem:destino`.
  const specs = positional.slice(1);
  // `:` sozinho: todas as que já existem no remoto. `:destino` apaga.
  if (specs.some((spec) => /^\+?:$/.test(spec))) all = true;
  const published = specs.filter((spec) => !/^\+?:/.test(spec));
  if (!all && published.length === 0 && (specs.length > 0 || tags)) return null;
  const refs = published
    .flatMap((spec) => spec.split(":"))
    .map(branchOf)
    .filter(Boolean);
  // `refs/heads/*`: todas, como `--all`.
  return { dir, refs, all: all || refs.some((ref) => ref.includes("*")) };
}

/** Os argumentos a partir do subcomando: `gh -R dono/repo pr create` → `pr create`. */
function withoutGlobalOptions(args: readonly string[]): readonly string[] {
  let start = 0;
  while (args[start]?.startsWith("-")) start += /^(-R|--repo)$/.test(args[start]!) ? 2 : 1;
  return args.slice(start);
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
  const graphql =
    args[0] === "api" && args.includes("graphql")
      ? args.find((arg) => arg.includes("createPullRequest"))
      : undefined;
  if (graphql) {
    // Numa variável (`headRefName: $head`), o nome pode estar em qualquer campo: vale a branch atual.
    const name = /headRefName:\s*\\?"([^"\\]+)/.exec(graphql)?.[1];
    return { dir: cwd, refs: name ? [branchOf(name.split(":").at(-1)!)] : [], all: false };
  }
  if (!creates && !viaApi) return null;
  // No `gh api`, `-H` é um cabeçalho HTTP: a branch vem no campo `head`.
  const field = /^(?:-[fF]|--(?:raw-)?field=)?head=(.+)$/;
  const source = viaApi
    ? args.map((arg) => field.exec(arg)?.[1]).find(Boolean)
    : value("-H", "--head");
  // `dono:branch` num fork.
  const head = source?.split(":").at(-1);
  return { dir: cwd, refs: head ? [branchOf(head)] : [], all: false };
}

/** Os pushes e aberturas de PR do comando, na ordem. */
export function findPublications(
  command: string,
  cwd: string,
  shell: Shell = "bash",
): Publication[] {
  const found: Publication[] = [];
  let dir = cwd;
  for (const words of segments(command, shell)) {
    let start = 0;
    while (
      start < words.length &&
      (KEYWORDS.has(words[start]!) || /^[A-Za-z_]\w*=/.test(words[start]!))
    ) {
      start += 1;
    }
    if (words[start] && WRAPPERS.has(executable(words[start]!))) {
      const wrapped = words.findIndex(
        (word, index) => index > start && COMMANDS.has(executable(word)),
      );
      if (wrapped >= 0) start = wrapped;
    }
    const name = words[start] ? executable(words[start]!) : "";
    const args = words.slice(start + 1);
    if (name === "cd" || name === "set-location" || name === "pushd") {
      if (args[0]) dir = resolveDir(dir, args[0]);
    } else if (name === "git") {
      const push = gitPush(args, dir);
      if (push) found.push(push);
    } else if (name === "gh") {
      const pullRequest = openPullRequest(withoutGlobalOptions(args), dir);
      if (pullRequest) found.push(pullRequest);
    } else if (SHELLS.has(name)) {
      const inner = SHELLS.get(name)!;
      const flag = args.findIndex((arg) => COMMAND_FLAG[inner].test(arg));
      if (flag >= 0) found.push(...findPublications(args.slice(flag + 1).join(" "), dir, inner));
    } else if (EVALS.has(name)) {
      found.push(...findPublications(args.join(" "), dir, shell));
    }
  }
  return found;
}
