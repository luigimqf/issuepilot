// O repositório local do dev na implementação e nos quality gates (feature 013): a branch da tarefa, o commit
// avaliado e as mudanças sem commit. O modelo não informa nada disso; as ferramentas leem daqui.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** Linha que um commit acrescentou a um arquivo. */
export interface AddedLine {
  commit: string;
  file: string;
  line: number;
  text: string;
}

export interface GitWorkspace {
  /** Nula com o HEAD solto ou fora de um repositório. */
  currentBranch(root: string): Promise<string | null>;
  head(root: string): Promise<string | null>;
  /** Arquivos modificados, novos ou apagados sem commit, menos os que estão sob `ignoring`. */
  dirtyFiles(root: string, ignoring?: string): Promise<string[]>;
  isValidBranchName(root: string, name: string): Promise<boolean>;
  /** A branch existe aqui ou no remoto `origin` (como está na máquina, sem `fetch`). */
  branchExists(root: string, name: string): Promise<boolean>;
  /** Referência do branch padrão: a do remoto, como está na máquina, ou a local; nula sem nenhuma. */
  baseRef(root: string, defaultBranch: string): Promise<string | null>;
  mergeBase(root: string, ref: string): Promise<string | null>;
  /** Commit completo, só se existe e está no histórico da branch atual. */
  resolveCommit(root: string, sha: string): Promise<string | null>;
  /**
   * Cria a branch a partir de `base` e muda para ela. Como `switchTo`, sobrepõe o que estiver sem commit no
   * caminho: quem chama já conferiu que só há arquivos da spec, e os grava de novo depois.
   */
  createBranch(root: string, name: string, base: string): Promise<void>;
  switchTo(root: string, name: string): Promise<void>;
  /**
   * Envia a branch ao remoto `origin` (feature 014: só na abertura do PR). Sem forçar: se o remoto tem commits
   * que a branch local não tem, o Git recusa.
   */
  push(root: string, branch: string): Promise<void>;
  /** Linhas acrescentadas em cada commit de `base..HEAD`: o que saiu num commit seguinte continua no histórico. */
  addedLines(root: string, base: string): Promise<AddedLine[]>;
  /** Arquivos que mudaram entre `base` e o HEAD, inclusive os apagados (a renomeação conta como os dois). */
  changedFiles(root: string, base: string): Promise<string[]>;
  /** Todos os arquivos do HEAD. */
  files(root: string): Promise<string[]>;
  /** Conteúdo do arquivo no commit; nulo se não existe nele. */
  fileAt(root: string, commit: string, file: string): Promise<string | null>;
  /** Roda `use` numa cópia temporária do commit, fora da pasta do dev, e a remove no fim. */
  withCheckout<T>(root: string, commit: string, use: (dir: string) => Promise<T>): Promise<T>;
}

const TIMEOUT_MS = 60_000;
/** O diff de uma branch pode ser grande (lockfiles, arquivos gerados). */
const DIFF_MAX_BYTES = 256 * 1024 * 1024;

export class GitError extends Error {
  constructor(readonly detail: string) {
    super("O Git recusou a operação.");
    this.name = "GitError";
  }
}

function git(root: string, args: string[], maxBuffer = 16 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd: root,
        timeout: TIMEOUT_MS,
        windowsHide: true,
        maxBuffer,
        // Nunca pede credencial no meio do comando.
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
      (error, stdout, stderr) => {
        if (error) reject(new GitError(stderr.trim()));
        else resolve(stdout);
      },
    );
  });
}

const tryGit = async (root: string, args: string[]): Promise<string | null> => {
  try {
    return (await git(root, args)).trim() || null;
  } catch {
    return null;
  }
};

const succeeds = async (root: string, args: string[]): Promise<boolean> => {
  try {
    await git(root, args);
    return true;
  } catch {
    return false;
  }
};

/** Caminho numa linha `+++`: entre aspas, com escapes, se tem caractere especial; com TAB no fim se tem espaço. */
function diffPath(raw: string): string | null {
  let name = raw.replace(/[\t\r]+$/, "");
  if (name.startsWith('"')) {
    const escapes: Record<string, string> = { t: "\t", n: "\n", r: "\r" };
    name = name
      .slice(1, -1)
      .replace(/\\([0-7]{3}|.)/g, (_match, code: string) =>
        code.length === 3 ? String.fromCharCode(Number.parseInt(code, 8)) : (escapes[code] ?? code),
      );
  }
  return name === "/dev/null" ? null : name.replace(/^b\//, "");
}

/**
 * Lê a saída de `git log --patch --unified=0 --format=%x00%H`. Conta as linhas de cada trecho pelo cabeçalho `@@`:
 * um conteúdo que começa com "++ b/" não se confunde com o cabeçalho do arquivo. Num commit de merge (`-c`), o
 * trecho tem um `@` a mais por lado e uma coluna de sinal para cada um: só conta a linha que nenhum lado tinha.
 */
function parseAddedLines(output: string): AddedLine[] {
  const added: AddedLine[] = [];
  let commit = "";
  let file: string | null = null;
  let line = 0;
  let removedLeft = 0;
  let addedLeft = 0;
  /** Linhas do resultado que faltam no trecho de um merge, e quantos lados ele tem. */
  let mergedLeft = 0;
  let sides = 0;
  for (const row of output.split("\n")) {
    if (mergedLeft > 0) {
      const signs = row.slice(0, sides);
      // Linha que saiu, ou "\\ No newline at end of file": não está no resultado.
      if (signs.includes("-") || signs.startsWith("\\")) continue;
      if (file && signs === "+".repeat(sides)) {
        added.push({ commit, file, line, text: row.slice(sides).replace(/\r$/, "") });
      }
      mergedLeft -= 1;
      line += 1;
    } else if (removedLeft > 0 && row.startsWith("-")) {
      removedLeft -= 1;
    } else if (addedLeft > 0 && row.startsWith("+")) {
      if (file) added.push({ commit, file, line, text: row.slice(1).replace(/\r$/, "") });
      addedLeft -= 1;
      line += 1;
    } else if (row.startsWith("\0")) {
      commit = row.slice(1);
      file = null;
    } else if (row.startsWith("+++ ")) {
      file = diffPath(row.slice(4));
    } else {
      const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
      if (hunk) {
        removedLeft = Number(hunk[1] ?? 1);
        line = Number(hunk[2]);
        addedLeft = Number(hunk[3] ?? 1);
      }
      const merged = /^@@(@+) (?:-\d+(?:,\d+)? )+\+(\d+)(?:,(\d+))? @@\1/.exec(row);
      if (merged) {
        sides = merged[1]!.length + 1;
        line = Number(merged[2]);
        mergedLeft = Number(merged[3] ?? 1);
      }
    }
  }
  return added;
}

const nulSeparated = (output: string) => output.split("\0").filter(Boolean);

export function createGitWorkspace(): GitWorkspace {
  const refExists = (root: string, ref: string) =>
    succeeds(root, ["show-ref", "--verify", "--quiet", ref]);

  return {
    currentBranch: (root) => tryGit(root, ["branch", "--show-current"]),
    head: (root) => tryGit(root, ["rev-parse", "--verify", "HEAD"]),

    async dirtyFiles(root, ignoring) {
      // `-z`: caminhos sem aspas nem escape. Numa renomeação, o nome antigo vem num campo próprio.
      const output = await git(root, ["status", "--porcelain", "-z", "--untracked-files=all"]);
      const files: string[] = [];
      const fields = output.split("\0").filter(Boolean);
      for (let i = 0; i < fields.length; i += 1) {
        const field = fields[i]!;
        files.push(field.slice(3));
        if (/^[RC]/.test(field)) i += 1;
      }
      return ignoring ? files.filter((file) => !file.startsWith(ignoring)) : files;
    },

    // `refs/heads/<nome>`, e não `--branch`, que aceitaria atalhos como `@{-1}`.
    isValidBranchName: async (root, name) =>
      !name.startsWith("-") && (await succeeds(root, ["check-ref-format", `refs/heads/${name}`])),

    branchExists: async (root, name) =>
      (await refExists(root, `refs/heads/${name}`)) ||
      (await refExists(root, `refs/remotes/origin/${name}`)),

    async baseRef(root, defaultBranch) {
      for (const ref of [`refs/remotes/origin/${defaultBranch}`, `refs/heads/${defaultBranch}`]) {
        if (await refExists(root, ref)) return ref;
      }
      return null;
    },

    mergeBase: (root, ref) => tryGit(root, ["merge-base", "HEAD", ref]),

    async resolveCommit(root, sha) {
      if (!/^[0-9a-f]{7,64}$/i.test(sha)) return null;
      const commit = await tryGit(root, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
      if (!commit) return null;
      return (await succeeds(root, ["merge-base", "--is-ancestor", commit, "HEAD"]))
        ? commit
        : null;
    },

    async createBranch(root, name, base) {
      await git(root, ["switch", "--quiet", "--force", "--no-track", "--create", name, base]);
    },

    async switchTo(root, name) {
      await git(root, ["switch", "--quiet", "--force", name]);
    },

    async push(root, branch) {
      // Referência completa dos dois lados: um nome que parece opção ou atalho (`--mirror`, `@`) não passa.
      if (
        !(await succeeds(root, ["check-ref-format", `refs/heads/${branch}`])) ||
        branch.startsWith("-")
      ) {
        throw new GitError("nome de branch inválido");
      }
      const ref = `refs/heads/${branch}`;
      // Sem os hooks de push do repositório nem as preferências do dev (`push.default`, `--force` por alias).
      await git(root, ["push", "--quiet", "--no-verify", "origin", `${ref}:${ref}`]);
    },

    async addedLines(root, base) {
      // Formato fixo, sem as preferências do dev (cores, prefixos, ferramenta de diff).
      const output = await git(
        root,
        [
          ...["-c", "core.quotePath=false", "log", "--reverse", "-c", "--patch"],
          ...["--unified=0", "--find-renames", "--no-color", "--no-ext-diff", "--no-textconv"],
          ...["--src-prefix=a/", "--dst-prefix=b/", "--no-show-signature", "--format=%x00%H"],
          ...[`${base}..HEAD`, "--"],
        ],
        DIFF_MAX_BYTES,
      );
      return parseAddedLines(output);
    },

    async changedFiles(root, base) {
      const args = ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", base, "HEAD"];
      return nulSeparated(await git(root, [...args, "--"]));
    },

    files: async (root) =>
      nulSeparated(await git(root, ["ls-tree", "-r", "--name-only", "-z", "HEAD"])),

    async fileAt(root, commit, file) {
      if (!(await succeeds(root, ["cat-file", "-e", `${commit}:${file}`]))) return null;
      return git(root, ["cat-file", "blob", `${commit}:${file}`], DIFF_MAX_BYTES);
    },

    async withCheckout(root, commit, use) {
      const parent = await mkdtemp(path.join(tmpdir(), "issue-pilot-base-"));
      const dir = path.join(parent, "base");
      try {
        // Sem os hooks do repositório (`post-checkout`): é só uma cópia para leitura.
        const hooksOff = ["-c", `core.hooksPath=${parent}`];
        await git(root, [...hooksOff, "worktree", "add", "--quiet", "--detach", dir, commit]);
        return await use(dir);
      } finally {
        await tryGit(root, ["worktree", "remove", "--force", dir]);
        await rm(parent, { recursive: true, force: true }).catch(() => undefined);
        await tryGit(root, ["worktree", "prune"]);
      }
    },
  };
}
