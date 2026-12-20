// Sessão de CLI dos testes: inicia o MCP server compilado (apps/mcp-server/dist/main.js) por stdio, como o
// plugin faz, apontando para a API do e2e. O cofre do token é um arquivo numa pasta temporária, e o
// "repositório local" é um repositório Git temporário com o remote `origin` pedido.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { apiUrl } from "../e2e/urls.js";

const SERVER_ENTRY = resolve(import.meta.dirname, "../../apps/mcp-server/dist/main.js");
const HOOK_ENTRY = resolve(import.meta.dirname, "../../apps/mcp-server/dist/hook.js");

const GIT_IDENTITY = [
  ...["-c", "user.name=Issue-Pilot Tests", "-c", "user.email=tests@example.com"],
  ...["-c", "commit.gpgsign=false"],
];

export interface CliSessionOptions {
  /** Remote `origin` do repositório local; sem ele, a pasta não é um repositório Git. */
  remote?: string;
  /** Token de CLI já guardado no cofre (dev que já fez login). */
  token?: string;
  /** Variáveis de ambiente a mais para o MCP server (ex. a versão do plugin simulada). */
  env?: Record<string, string>;
  /** `PATH` do MCP server só com estas pastas (ex. só a do `git`, para um repositório "sem pnpm"). */
  pathDirs?: string[];
  /** Arquivos gravados na pasta do repositório local antes de o MCP server subir (nome → conteúdo). */
  files?: Record<string, string>;
  /** Faz o commit dos arquivos (feature 011: o `save_spec` grava o último commit do `CLAUDE.md`). */
  commit?: boolean;
  /**
   * Cria uma cópia `--bare` local e a usa como destino do `git push` de `origin` (feature 014): o endereço de
   * leitura continua sendo `remote`, que é por onde o MCP server acha o repositório vinculado.
   */
  pushRemote?: boolean;
}

/** Pasta do executável do `git`: o mínimo que o MCP server precisa no `PATH` (lê o remote `origin`). */
export function gitDir(): string {
  const finder = process.platform === "win32" ? "where" : "which";
  const found = execFileSync(finder, ["git"], { encoding: "utf8" }).split(/\r?\n/)[0]!.trim();
  return dirname(found);
}

/**
 * Pasta para o `PATH` do MCP server em que só existe o `git`: um repositório "sem pnpm", mesmo que o pnpm
 * esteja instalado na mesma pasta do git (`/usr/bin`, `/opt/homebrew/bin`). Fora do Windows é uma pasta
 * temporária com um link para o git. No Windows o `git.exe` de `cmd/` não funciona fora da pasta dele (acha
 * o resto da instalação pelo próprio caminho): usa-se a pasta dele, conferindo que não tem pnpm.
 */
export function gitOnlyDir(): string {
  const real = gitDir();
  if (process.platform === "win32") {
    const intruders = readdirSync(real).filter((file) => /^pnpm(\.|$)/i.test(file));
    if (intruders.length > 0) {
      throw new Error(`A pasta do git (${real}) também tem o pnpm: o cenário "sem pnpm" não vale.`);
    }
    return real;
  }
  const dir = mkdtempSync(join(tmpdir(), "issue-pilot-git-only-"));
  symlinkSync(join(real, "git"), join(dir, "git"));
  return dir;
}

export interface ToolResult {
  text: string;
  isError: boolean;
}

export class CliSession {
  private constructor(
    private readonly client: Client,
    private readonly root: string,
    readonly projectDir: string,
    private readonly env: Record<string, string>,
    /** Pasta da cópia `--bare` que recebe o `git push` (com `pushRemote`); nula sem ela. */
    readonly pushRemoteDir: string | null,
  ) {}

  static async start(options: CliSessionOptions = {}): Promise<CliSession> {
    const root = mkdtempSync(join(tmpdir(), "issue-pilot-cli-"));
    const configDir = join(root, "config");
    const projectDir = join(root, "repo");
    mkdirSync(configDir);
    mkdirSync(projectDir);
    if (options.remote) {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: projectDir, stdio: "ignore" });
      git("init", "--quiet", "--initial-branch=main");
      git("remote", "add", "origin", options.remote);
    }
    let pushRemoteDir: string | null = null;
    if (options.remote && options.pushRemote) {
      pushRemoteDir = join(root, "origin.git");
      execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", pushRemoteDir], {
        stdio: "ignore",
      });
      execFileSync("git", ["remote", "set-url", "--push", "origin", pushRemoteDir], {
        cwd: projectDir,
        stdio: "ignore",
      });
    }
    for (const [name, content] of Object.entries(options.files ?? {})) {
      writeFileSync(join(projectDir, name), content);
    }
    if (options.commit && options.remote) {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: projectDir, stdio: "ignore" });
      git("add", "--all");
      git(...GIT_IDENTITY, "commit", "--quiet", "--message", "chore: arquivos do teste");
    }
    if (options.token) {
      // Formato do cofre em arquivo do MCP server (apps/mcp-server/src/token-store/file.ts).
      writeFileSync(
        join(configDir, "credentials.json"),
        JSON.stringify({ apiUrl, token: options.token }),
        { mode: 0o600 },
      );
    }

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }
    if (options.pathDirs) {
      // No Windows a variável pode se chamar `Path`: sai a que veio do ambiente e entra uma só.
      for (const key of Object.keys(env)) if (key.toLowerCase() === "path") delete env[key];
      env.PATH = options.pathDirs.join(delimiter);
    }
    const serverEnv = {
      ...env,
      MCP_API_URL: apiUrl,
      ISSUE_PILOT_TOKEN_STORE: "file",
      ISSUE_PILOT_CONFIG_DIR: configDir,
      CLAUDE_PROJECT_DIR: projectDir,
      ...options.env,
    };
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_ENTRY],
      cwd: projectDir,
      env: serverEnv,
      stderr: "pipe",
    });
    const client = new Client({ name: "issue-pilot-tests", version: "0.0.0" });
    await client.connect(transport);
    return new CliSession(client, root, projectDir, serverEnv, pushRemoteDir);
  }

  /** Token que o MCP server guardou no cofre em arquivo (depois do login). */
  storedToken(): string | null {
    const file = join(this.root, "config", "credentials.json");
    if (!existsSync(file)) return null;
    return (JSON.parse(readFileSync(file, "utf8")) as { token?: string }).token ?? null;
  }

  /** Arquivo do repositório local (caminho relativo à raiz); nulo se não existe. */
  readFile(relativePath: string): string | null {
    const file = join(this.projectDir, relativePath);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  }

  /** Grava um arquivo no repositório local, como o dev editando à mão. */
  writeFile(relativePath: string, content: string): void {
    const file = join(this.projectDir, relativePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  /** Roda o git no repositório local e devolve a saída. */
  git(...args: string[]): string {
    return execFileSync("git", args, { cwd: this.projectDir, encoding: "utf8" }).trim();
  }

  /** Último commit do repositório local. */
  headCommit(): string {
    return this.git("rev-parse", "HEAD");
  }

  /** Faz o commit de tudo o que mudou, como o `implementer`, e devolve o commit. */
  commitAll(message: string): string {
    this.git("add", "--all");
    this.git(...GIT_IDENTITY, "commit", "--quiet", "--message", message);
    return this.headCommit();
  }

  /** Roda o hook `PreToolUse` do plugin (feature 013) com a entrada que o Claude Code manda. */
  hook(command: string, toolName = "Bash"): { code: number | null; stderr: string } {
    const result = spawnSync(process.execPath, [HOOK_ENTRY], {
      cwd: this.projectDir,
      env: this.env,
      encoding: "utf8",
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        cwd: this.projectDir,
        tool_name: toolName,
        tool_input: { command },
      }),
    });
    return { code: result.status, stderr: result.stderr };
  }

  serverInfo(): { name: string; version: string } | undefined {
    return this.client.getServerVersion();
  }

  async toolNames(): Promise<string[]> {
    const { tools } = await this.client.listTools();
    return tools.map((tool) => tool.name).sort();
  }

  /** Chama a ferramenta e devolve o texto que o dev veria. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const result = await this.client.callTool({ name, arguments: args });
    const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
    return {
      text: content
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("\n"),
      isError: result.isError === true,
    };
  }

  async close(): Promise<void> {
    await this.client.close().catch(() => undefined);
    rmSync(this.root, { recursive: true, force: true });
  }
}
