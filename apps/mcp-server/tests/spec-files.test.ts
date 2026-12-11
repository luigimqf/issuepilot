// `createSpecFileStore` (feature 011): os arquivos da spec e o `git log` de verdade, numa pasta temporária. As
// ferramentas são testadas com um store em memória (`specs.test.ts`); aqui fica a implementação real.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSpecFileStore, PLAN_FILE, SPEC_DIR, SPEC_FILE } from "../src/spec-files.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ip-spec-files-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("createSpecFileStore", () => {
  it("grava os dois arquivos em .issue-pilot/specs/<chave>/ e os relê; ausentes, nulos", async () => {
    const root = tempDir();
    const store = createSpecFileStore();
    expect(await store.read(root, "PAG-42")).toEqual({ specMd: null, planJson: null });
    await store.write(root, "PAG-42", { specMd: "# Spec\n", planJson: '{"specVersion":1}\n' });
    const dir = join(root, SPEC_DIR, "PAG-42");
    expect(readFileSync(join(dir, SPEC_FILE), "utf8")).toBe("# Spec\n");
    expect(readFileSync(join(dir, PLAN_FILE), "utf8")).toBe('{"specVersion":1}\n');
    expect(await store.read(root, "PAG-42")).toEqual({
      specMd: "# Spec\n",
      planJson: '{"specVersion":1}\n',
    });
    // Gravar de novo substitui (restaurar a versão registrada).
    await store.write(root, "PAG-42", { specMd: "# v2\n", planJson: '{"specVersion":2}\n' });
    expect((await store.read(root, "PAG-42")).specMd).toBe("# v2\n");
  });

  it("lastCommit: o último commit que mexeu no arquivo; sem commit ou fora de um repositório, nulo", async () => {
    const root = tempDir();
    const store = createSpecFileStore();
    expect(await store.lastCommit(root, "CLAUDE.md")).toBeNull();
    git(root, "init", "-q");
    git(root, "config", "user.email", "dev@example.com");
    git(root, "config", "user.name", "Dev");
    git(root, "config", "commit.gpgsign", "false");
    writeFileSync(join(root, "CLAUDE.md"), "# Projeto\n");
    expect(await store.lastCommit(root, "CLAUDE.md")).toBeNull();
    git(root, "add", "CLAUDE.md");
    git(root, "commit", "-q", "-m", "CLAUDE.md");
    const first = git(root, "rev-parse", "HEAD");
    expect(await store.lastCommit(root, "CLAUDE.md")).toBe(first);
    // Um commit que não mexe no CLAUDE.md não muda a resposta.
    writeFileSync(join(root, "README.md"), "# Leia-me\n");
    git(root, "add", "README.md");
    git(root, "commit", "-q", "-m", "README");
    expect(await store.lastCommit(root, "CLAUDE.md")).toBe(first);
  });
});
