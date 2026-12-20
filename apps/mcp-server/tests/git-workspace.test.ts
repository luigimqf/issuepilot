// `createGitWorkspace` (feature 013) com o Git de verdade, numa pasta temporária.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGitWorkspace } from "../src/git-workspace.js";

const dirs: string[] = [];
// Git de verdade a cada teste: com a máquina ocupada (`pnpm test` roda os pacotes em paralelo), 5 s não bastam.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repository() {
  const root = mkdtempSync(join(tmpdir(), "ip-git-"));
  dirs.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (file: string, content: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  const commit = (message: string) => {
    git("add", "--all");
    git("commit", "--quiet", "--message", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "Testes");
  git("config", "user.email", "tests@example.com");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  write("README.md", "# app\n");
  const base = commit("base");
  return { root, git, write, commit, base };
}

const workspace = createGitWorkspace();
const SPEC_DIR = ".issue-pilot/specs/PAG-42/";

describe("o que a branch mudou (P10)", () => {
  it("linhas acrescentadas por commit, com arquivo e linha; o que saiu depois continua", async () => {
    const repo = repository();
    repo.write("src/antigo.ts", "um\ndois\ntrês\n");
    const base = repo.commit("antes");
    repo.write("src/antigo.ts", "um\ndois\nnovo\ntrês\n");
    repo.write("docs/nota com espaço é.md", "++ b/falso\n-- a/falso\nsem quebra no fim");
    const first = repo.commit("feat: um");
    repo.write("src/antigo.ts", "um\ndois\ntrês\n");
    const second = repo.commit("feat: desfaz");
    expect(second).not.toBe(first);
    expect(await workspace.addedLines(repo.root, base)).toEqual([
      { commit: first, file: "docs/nota com espaço é.md", line: 1, text: "++ b/falso" },
      { commit: first, file: "docs/nota com espaço é.md", line: 2, text: "-- a/falso" },
      { commit: first, file: "docs/nota com espaço é.md", line: 3, text: "sem quebra no fim" },
      { commit: first, file: "src/antigo.ts", line: 3, text: "novo" },
    ]);
  });

  it("renomear não torna nova a linha antiga; binário e preferências do dev não atrapalham", async () => {
    const repo = repository();
    repo.write("a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n");
    const base = repo.commit("antes");
    repo.git("config", "diff.noprefix", "true");
    repo.git("config", "color.ui", "always");
    repo.git("mv", "a.txt", "b.txt");
    repo.write("b.txt", "1\n2\n3\n4\n5\n6\n7\n8\nnove\n");
    writeFileSync(join(repo.root, "logo.bin"), Buffer.from([0, 1, 2, 0, 255]));
    const commit = repo.commit("feat: renomeia");
    expect(await workspace.addedLines(repo.root, base)).toEqual([
      { commit, file: "b.txt", line: 9, text: "nove" },
    ]);
    await expect(workspace.addedLines(repo.root, "naoexiste")).rejects.toThrow();
  });

  it("commit de merge: só o que a resolução do conflito criou, não o que veio dos dois lados", async () => {
    const repo = repository();
    repo.write("a.txt", "um\ndois\ntrês\n");
    const base = repo.commit("antes");
    repo.git("switch", "--quiet", "-c", "feat/PAG-42");
    repo.write("a.txt", "um\nda branch\ntrês\n");
    const own = repo.commit("feat: branch");
    repo.git("switch", "--quiet", "main");
    repo.write("a.txt", "um\ndo main\ntrês\n");
    repo.write("b.txt", "só do main\n");
    repo.commit("feat: main");
    repo.git("switch", "--quiet", "feat/PAG-42");
    expect(() => repo.git("merge", "--quiet", "main")).toThrow();
    repo.write("a.txt", "um\nda branch\ndo main\n++ criada no merge\ntrês\n");
    const merge = repo.commit("merge");
    const added = await workspace.addedLines(repo.root, "main");
    expect(added).toEqual([
      { commit: own, file: "a.txt", line: 2, text: "da branch" },
      { commit: merge, file: "a.txt", line: 4, text: "++ criada no merge" },
    ]);
    expect(base).toBeTruthy();
  });

  it("arquivos mudados, arquivos do HEAD e conteúdo num commit", async () => {
    const repo = repository();
    repo.write("velho.lock", "x\n");
    const base = repo.commit("antes");
    repo.git("rm", "--quiet", "velho.lock");
    repo.write("web/package lock é.json", "{}\n");
    const head = repo.commit("feat: troca");
    expect((await workspace.changedFiles(repo.root, base)).sort()).toEqual([
      "velho.lock",
      "web/package lock é.json",
    ]);
    expect((await workspace.files(repo.root)).sort()).toEqual([
      "README.md",
      "web/package lock é.json",
    ]);
    expect(await workspace.fileAt(repo.root, head, "web/package lock é.json")).toBe("{}\n");
    expect(await workspace.fileAt(repo.root, base, "velho.lock")).toBe("x\n");
    expect(await workspace.fileAt(repo.root, head, "velho.lock")).toBeNull();
  });
});

describe("leitura", () => {
  it("branch atual, HEAD, e nulos fora de um repositório", async () => {
    const repo = repository();
    expect(await workspace.currentBranch(repo.root)).toBe("main");
    expect(await workspace.head(repo.root)).toBe(repo.base);
    repo.git("checkout", "--quiet", "--detach");
    expect(await workspace.currentBranch(repo.root)).toBeNull();
    const outside = mkdtempSync(join(tmpdir(), "ip-nogit-"));
    dirs.push(outside);
    expect(await workspace.head(outside)).toBeNull();
  });

  it("mudanças sem commit: modificadas, novas e apagadas, menos a pasta ignorada", async () => {
    const repo = repository();
    expect(await workspace.dirtyFiles(repo.root)).toEqual([]);
    repo.write("README.md", "# outra\n");
    repo.write("src/novo com espaço.ts", "x\n");
    repo.write(`${SPEC_DIR}spec.md`, "# Spec\n");
    expect((await workspace.dirtyFiles(repo.root)).sort()).toEqual([
      ".issue-pilot/specs/PAG-42/spec.md",
      "README.md",
      "src/novo com espaço.ts",
    ]);
    expect((await workspace.dirtyFiles(repo.root, SPEC_DIR)).sort()).toEqual([
      "README.md",
      "src/novo com espaço.ts",
    ]);
  });

  it("a base é o branch padrão remoto, se existe, ou o local; merge-base com ele", async () => {
    const repo = repository();
    expect(await workspace.baseRef(repo.root, "main")).toBe("refs/heads/main");
    expect(await workspace.baseRef(repo.root, "develop")).toBeNull();
    repo.git("update-ref", "refs/remotes/origin/main", repo.base);
    expect(await workspace.baseRef(repo.root, "main")).toBe("refs/remotes/origin/main");
    repo.git("switch", "--quiet", "-c", "feat/PAG-42");
    repo.write("a.txt", "a\n");
    repo.commit("a");
    expect(await workspace.mergeBase(repo.root, "refs/remotes/origin/main")).toBe(repo.base);
    expect(await workspace.mergeBase(repo.root, "refs/heads/nope")).toBeNull();
  });

  it("commit informado: só o que existe e está na branch, em forma completa", async () => {
    const repo = repository();
    expect(await workspace.resolveCommit(repo.root, repo.base.slice(0, 8))).toBe(repo.base);
    expect(await workspace.resolveCommit(repo.root, "0000000")).toBeNull();
    expect(await workspace.resolveCommit(repo.root, "--all")).toBeNull();
    repo.git("switch", "--quiet", "-c", "outra");
    repo.write("a.txt", "a\n");
    const other = repo.commit("a");
    repo.git("switch", "--quiet", "main");
    expect(await workspace.resolveCommit(repo.root, other)).toBeNull();
  });
});

describe("branch da tarefa", () => {
  it.each([
    ["feat/PAG-42-pix", true],
    ["PAG-42", true],
    ["feat/PAG 42", false],
    ["-PAG-42", false],
    ["feat/PAG-42..x", false],
    ["feat/PAG-42.lock", false],
    ["@{-1}", false],
  ])("nome %s: %s", async (name, valid) => {
    expect(await workspace.isValidBranchName(repository().root, name)).toBe(valid);
  });

  it("cria a partir da base, levando os arquivos da spec ainda sem commit e sem seguir o remoto", async () => {
    const repo = repository();
    repo.git("update-ref", "refs/remotes/origin/main", repo.base);
    repo.write("local.txt", "só na main local\n");
    repo.commit("commit que não foi enviado");
    repo.write(`${SPEC_DIR}spec.md`, "# Spec\n");
    await workspace.createBranch(repo.root, "feat/PAG-42", "refs/remotes/origin/main");
    expect(await workspace.currentBranch(repo.root)).toBe("feat/PAG-42");
    expect(await workspace.head(repo.root)).toBe(repo.base);
    expect(existsSync(join(repo.root, "local.txt"))).toBe(false);
    expect(readFileSync(join(repo.root, `${SPEC_DIR}spec.md`), "utf8")).toBe("# Spec\n");
    expect(repo.git("config", "--list")).not.toContain("branch.feat/PAG-42");
  });

  it("volta a uma branch que já tem outra versão da spec, com a nova sem commit na pasta", async () => {
    const repo = repository();
    await workspace.createBranch(repo.root, "feat/PAG-42", "refs/heads/main");
    repo.write(`${SPEC_DIR}spec.md`, "# Spec v1\n");
    repo.commit("spec v1");
    repo.git("switch", "--quiet", "main");
    // O `save_spec` gravou a v2 com a main aberta: o arquivo não existe aqui e bloquearia um switch comum.
    repo.write(`${SPEC_DIR}spec.md`, "# Spec v2\n");
    expect(await workspace.branchExists(repo.root, "feat/PAG-42")).toBe(true);
    expect(await workspace.branchExists(repo.root, "feat/PAG-43")).toBe(false);
    await workspace.switchTo(repo.root, "feat/PAG-42");
    expect(await workspace.currentBranch(repo.root)).toBe("feat/PAG-42");
  });

  it("branch que só existe no remoto é trazida", async () => {
    const repo = repository();
    repo.git("remote", "add", "origin", "https://example.test/acme/payments.git");
    repo.git("update-ref", "refs/remotes/origin/feat/PAG-42", repo.base);
    expect(await workspace.branchExists(repo.root, "feat/PAG-42")).toBe(true);
    await workspace.switchTo(repo.root, "feat/PAG-42");
    expect(await workspace.currentBranch(repo.root)).toBe("feat/PAG-42");
  });
});

describe("cópia temporária da base", () => {
  it("existe só durante a função, mesmo se ela falhar, e não mexe na pasta do dev", async () => {
    const repo = repository();
    repo.write("README.md", "# nova\n");
    repo.commit("nova");
    let copy = "";
    const content = await workspace.withCheckout(repo.root, repo.base, async (dir) => {
      copy = dir;
      return readFileSync(join(dir, "README.md"), "utf8");
    });
    expect(content).toBe("# app\n");
    expect(existsSync(copy)).toBe(false);
    await expect(
      workspace.withCheckout(repo.root, repo.base, async (dir) => {
        copy = dir;
        throw new Error("falhou");
      }),
    ).rejects.toThrow("falhou");
    expect(existsSync(copy)).toBe(false);
    expect(repo.git("worktree", "list").split("\n")).toHaveLength(1);
    expect(readFileSync(join(repo.root, "README.md"), "utf8")).toBe("# nova\n");
  });
});

describe("push da branch (feature 014)", () => {
  function withOrigin() {
    const repo = repository();
    const bare = mkdtempSync(join(tmpdir(), "ip-git-origin-"));
    dirs.push(bare);
    execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", bare]);
    repo.git("remote", "add", "origin", bare);
    const remoteHead = (branch: string) =>
      execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
        cwd: bare,
        encoding: "utf8",
      }).trim();
    return { ...repo, bare, remoteHead };
  }

  it("envia a branch ao origin, e de novo depois de mais commits", async () => {
    const repo = withOrigin();
    repo.git("switch", "--quiet", "-c", "feat/PAG-42-pix");
    repo.write("src/pix.ts", "pix\n");
    const first = repo.commit("feat: pix");
    await workspace.push(repo.root, "feat/PAG-42-pix");
    expect(repo.remoteHead("feat/PAG-42-pix")).toBe(first);
    repo.write("src/pix.ts", "pix 2\n");
    const second = repo.commit("fix: pix");
    await workspace.push(repo.root, "feat/PAG-42-pix");
    expect(repo.remoteHead("feat/PAG-42-pix")).toBe(second);
    // Só a branch pedida: o branch padrão não vai junto.
    expect(() => repo.remoteHead("main")).toThrow();
  });

  it("não força: com o remoto à frente por outro caminho, recusa e não muda o remoto", async () => {
    const repo = withOrigin();
    repo.git("switch", "--quiet", "-c", "feat/PAG-42-pix");
    repo.write("src/pix.ts", "pix\n");
    repo.commit("feat: pix");
    await workspace.push(repo.root, "feat/PAG-42-pix");
    const remote = repo.remoteHead("feat/PAG-42-pix");
    // A história local é reescrita: o push simples seria recusado.
    repo.git("commit", "--quiet", "--amend", "--message", "feat: pix reescrito");
    await expect(workspace.push(repo.root, "feat/PAG-42-pix")).rejects.toThrow(
      "O Git recusou a operação.",
    );
    expect(repo.remoteHead("feat/PAG-42-pix")).toBe(remote);
  });

  it("sem remoto, ou com nome que parece opção: recusa", async () => {
    const repo = repository();
    await expect(workspace.push(repo.root, "main")).rejects.toThrow();
    const other = withOrigin();
    await expect(workspace.push(other.root, "--mirror")).rejects.toThrow();
    expect(() => other.remoteHead("main")).toThrow();
  });
});
