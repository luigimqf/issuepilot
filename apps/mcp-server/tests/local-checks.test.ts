// Checagens locais do /issue-pilot:doc (feature 008): executável dos comandos do perfil e o CLAUDE.md da pasta.
// Nenhum comando do perfil é executado: só se procura o executável.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLocalEnvironment,
  executableOf,
  findExecutable,
  LOCAL_CLAUDE_MD_MAX_BYTES,
} from "../src/local-checks.js";

// Git de verdade: com a máquina ocupada (`pnpm test` roda os pacotes em paralelo), 5 s não bastam.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "ip-local-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("executableOf: o executável de um comando do perfil", () => {
  it.each([
    ["pnpm test", "pnpm"],
    ["  npm   run lint ", "npm"],
    ["CI=1 NODE_ENV=test pnpm test", "pnpm"],
    ['"C:\\Program Files\\nodejs\\npm.cmd" test', "C:\\Program Files\\nodejs\\npm.cmd"],
    ["'my tool' --check", "my tool"],
    ["./scripts/test.sh --all", "./scripts/test.sh"],
    ["pnpm lint && pnpm typecheck", "pnpm"],
    ["make test; echo fim", "make"],
    ["env FOO=1 go test ./...", "go"],
    ["npx --yes vitest run", "npx"],
  ])("%s → %s", (command, expected) => {
    expect(executableOf(command)).toBe(expected);
  });

  it("comando vazio ou só com variáveis não tem executável", () => {
    expect(executableOf("")).toBeNull();
    expect(executableOf("   ")).toBeNull();
    expect(executableOf("CI=1")).toBeNull();
  });
});

describe("findExecutable: procura no PATH, sem executar", () => {
  const exists = (files: string[]) => async (path: string) => files.includes(path);

  it("posix: acha em qualquer pasta do PATH", async () => {
    const options = {
      platform: "linux" as const,
      env: { PATH: "/usr/local/bin:/usr/bin" },
      projectDir: "/repo",
      isFile: exists(["/usr/bin/pnpm"]),
    };
    expect(await findExecutable("pnpm", options)).toBe(true);
    expect(await findExecutable("yarn", options)).toBe(false);
  });

  it("windows: tenta as extensões do PATHEXT e aceita a variável Path", async () => {
    const options = {
      platform: "win32" as const,
      env: { Path: "C:\\tools;C:\\node", PATHEXT: ".COM;.EXE;.CMD" },
      projectDir: "C:\\repo",
      isFile: exists(["C:\\node\\pnpm.CMD", "C:\\tools\\git.EXE"]),
    };
    expect(await findExecutable("pnpm", options)).toBe(true);
    expect(await findExecutable("git", options)).toBe(true);
    expect(await findExecutable("yarn", options)).toBe(false);
  });

  it("caminho relativo é conferido a partir da pasta do repositório; absoluto, como está", async () => {
    const options = {
      platform: "linux" as const,
      env: { PATH: "/usr/bin" },
      projectDir: "/repo",
      isFile: exists(["/repo/scripts/test.sh", "/opt/tool"]),
    };
    expect(await findExecutable("./scripts/test.sh", options)).toBe(true);
    expect(await findExecutable("scripts/outro.sh", options)).toBe(false);
    expect(await findExecutable("/opt/tool", options)).toBe(true);
  });

  it("comandos internos do shell contam como encontrados; PATH vazio não acha nada", async () => {
    const options = {
      platform: "linux" as const,
      env: {},
      projectDir: "/repo",
      isFile: exists([]),
    };
    expect(await findExecutable("cd", options)).toBe(true);
    expect(await findExecutable("echo", options)).toBe(true);
    expect(await findExecutable("pnpm", options)).toBe(false);
  });
});

describe("ambiente local: CLAUDE.md da pasta e rascunho", () => {
  it("lê o CLAUDE.md da raiz; ausente → nulo; acima do limite → too_large", async () => {
    const dir = tempDir();
    const local = createLocalEnvironment();
    expect(await local.readClaudeMd(dir)).toBeNull();
    writeFileSync(join(dir, "CLAUDE.md"), "# Projeto\n");
    expect(await local.readClaudeMd(dir)).toBe("# Projeto\n");
    writeFileSync(join(dir, "CLAUDE.md"), "x".repeat(LOCAL_CLAUDE_MD_MAX_BYTES + 1));
    expect(await local.readClaudeMd(dir)).toBe("too_large");
  });

  it("repositoryRoot: a raiz de qualquer subpasta; fora de um repositório → nulo", async () => {
    const dir = tempDir();
    const local = createLocalEnvironment();
    expect(await local.repositoryRoot(dir)).toBeNull();
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const sub = join(dir, "apps", "web");
    mkdirSync(sub, { recursive: true });
    for (const from of [dir, sub]) {
      const root = await local.repositoryRoot(from);
      expect(root).not.toBeNull();
      expect(realpathSync.native(root!)).toBe(realpathSync.native(dir));
    }
    // O CLAUDE.md é o da raiz, mesmo com o comando rodando na subpasta.
    writeFileSync(join(dir, "CLAUDE.md"), "# Raiz\n");
    expect(await local.readClaudeMd((await local.repositoryRoot(sub))!)).toBe("# Raiz\n");
  });

  it("o rascunho só é gravado se o arquivo não existe, e sempre na raiz", async () => {
    const dir = tempDir();
    const local = createLocalEnvironment();
    expect(await local.writeClaudeMdDraft(dir, "# Rascunho\n")).toBe("created");
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("# Rascunho\n");
    expect(await local.writeClaudeMdDraft(dir, "# Outro\n")).toBe("exists");
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("# Rascunho\n");
  });
});
