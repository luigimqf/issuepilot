// Checagens locais do /issue-pilot:doc (feature 008): dependem da máquina do dev, então rodam aqui e não na API.
// Os comandos do perfil são dado do tenant: nenhum deles é executado. Só se procura o executável do primeiro
// comando no PATH (ou o arquivo, se for um caminho). O único arquivo do repositório que este módulo lê ou
// grava é o `CLAUDE.md` da raiz.
import { open, readFile, stat } from "node:fs/promises";
import path from "node:path";

/** Nome do arquivo de referência do projeto, na raiz do repositório. */
export const CLAUDE_MD_FILE = "CLAUDE.md";

/** Acima disso o arquivo local não é lido (o servidor aceita até 200 000 caracteres). */
export const LOCAL_CLAUDE_MD_MAX_BYTES = 800_000;

/** Comandos internos do shell: não existem como arquivo no PATH. */
const SHELL_BUILTINS = new Set([
  "cd",
  "echo",
  "exit",
  "export",
  "set",
  "source",
  "test",
  "true",
  ".",
]);

/** Separa o começo do comando em palavras, respeitando aspas, até o primeiro operador (`&&`, `;`, `|`). */
function firstCommandWords(command: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: string | null = null;
  let started = false;
  const push = () => {
    if (started) words.push(current);
    current = "";
    started = false;
  };
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (char === ";" || char === "|" || char === "&") {
      break;
    } else if (/\s/.test(char)) {
      push();
    } else {
      current += char;
      started = true;
    }
  }
  push();
  return words;
}

/**
 * Executável que um comando do perfil chama primeiro: pula variáveis de ambiente na frente (`CI=1 pnpm test`)
 * e o `env`. Nulo se o comando não tem executável.
 */
export function executableOf(command: string): string | null {
  for (const word of firstCommandWords(command)) {
    if (word === "env" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    return word;
  }
  return null;
}

export interface FindExecutableOptions {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** Pasta do repositório local: base dos caminhos relativos (`./scripts/test.sh`). */
  projectDir: string;
  isFile(file: string): Promise<boolean>;
}

/** O executável existe? Procura no PATH (com as extensões do PATHEXT no Windows) ou confere o caminho. */
export async function findExecutable(
  name: string,
  options: FindExecutableOptions,
): Promise<boolean> {
  if (SHELL_BUILTINS.has(name)) return true;
  const windows = options.platform === "win32";
  const paths = windows ? path.win32 : path.posix;
  // No Windows a variável pode se chamar `Path`.
  const envValue = (wanted: string) =>
    Object.entries(options.env).find(([key]) => key.toUpperCase() === wanted)?.[1] ?? "";
  const extensions = windows
    ? ["", ...(envValue("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)]
    : [""];
  const candidates = (base: string) => extensions.map((extension) => `${base}${extension}`);

  const isPath = name.includes("/") || (windows && name.includes("\\"));
  const bases = isPath
    ? [paths.isAbsolute(name) ? name : paths.join(options.projectDir, name)]
    : envValue("PATH")
        .split(paths.delimiter)
        .filter(Boolean)
        .map((dir) => paths.join(dir, name));
  for (const base of bases) {
    for (const candidate of candidates(base)) {
      if (await options.isFile(candidate)) return true;
    }
  }
  return false;
}

/** O que as ferramentas usam da máquina do dev (os testes injetam um ambiente simulado). */
export interface LocalEnvironment {
  /** `CLAUDE.md` da raiz da pasta; nulo se não existe; `too_large` acima do limite. */
  readClaudeMd(projectDir: string): Promise<string | null | "too_large">;
  /** O executável existe no PATH (ou no caminho, relativo à pasta)? Nada é executado. */
  findExecutable(name: string, projectDir: string): Promise<boolean>;
  isGitRepository(projectDir: string): Promise<boolean>;
  /** Grava o `CLAUDE.md` na raiz só se ele não existir; nunca sobrescreve. */
  writeClaudeMdDraft(projectDir: string, content: string): Promise<"created" | "exists">;
}

const isFile = async (file: string) => {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
};

export function createLocalEnvironment(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): LocalEnvironment {
  return {
    async readClaudeMd(projectDir) {
      const file = path.join(projectDir, CLAUDE_MD_FILE);
      try {
        const info = await stat(file);
        if (!info.isFile()) return null;
        if (info.size > LOCAL_CLAUDE_MD_MAX_BYTES) return "too_large";
        return await readFile(file, "utf8");
      } catch {
        return null;
      }
    },
    findExecutable: (name, projectDir) =>
      findExecutable(name, { platform, env, projectDir, isFile }),
    async isGitRepository(projectDir) {
      try {
        // Pasta `.git`, ou arquivo `.git` (worktree).
        await stat(path.join(projectDir, ".git"));
        return true;
      } catch {
        return false;
      }
    },
    async writeClaudeMdDraft(projectDir, content) {
      let handle;
      try {
        // `wx`: falha se o arquivo já existe (inclusive um link), em vez de sobrescrever.
        handle = await open(path.join(projectDir, CLAUDE_MD_FILE), "wx");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return "exists";
        throw error;
      }
      try {
        await handle.writeFile(content, "utf8");
      } finally {
        await handle.close();
      }
      return "created";
    },
  };
}
