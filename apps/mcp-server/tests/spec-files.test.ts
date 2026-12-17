// `createSpecFileStore` (feature 011): os arquivos da spec e o `git log` de verdade, numa pasta temporária. As
// ferramentas são testadas com um store em memória (`specs.test.ts`); aqui fica a implementação real.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSpecFileStore,
  PLAN_FILE,
  SPEC_DIR,
  SPEC_FILE,
  SpecPathOutsideRepositoryError,
} from "../src/spec-files.js";

// Git real: no Windows, com a máquina ocupada, passa dos 5 s padrão (armadilha do AGENTS.md).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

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

  // Detalhe menor da terceira revisão: um link commitado em .issue-pilot/specs/ levava a gravação para fora.
  // A junção ("junction") é o link de pasta que o Windows cria sem privilégio; nos outros sistemas, um symlink.
  it("caminho que passa por link para fora do repositório: recusa sem gravar nada lá fora", async () => {
    const content = { specMd: "# Spec\n", planJson: '{"specVersion":1}\n' };
    for (const linked of [".issue-pilot", `${SPEC_DIR}`, `${SPEC_DIR}/PAG-42`]) {
      const root = tempDir();
      const outside = tempDir();
      mkdirSync(join(root, linked, ".."), { recursive: true });
      symlinkSync(outside, join(root, linked), "junction");
      const store = createSpecFileStore();
      await expect(store.write(root, "PAG-42", content), linked).rejects.toBeInstanceOf(
        SpecPathOutsideRepositoryError,
      );
      for (const leaked of ["PAG-42", "specs", SPEC_FILE]) {
        expect(existsSync(join(outside, leaked)), `${linked} → ${leaked}`).toBe(false);
      }
    }
    // Link que aponta para dentro do próprio repositório não sai dele: grava.
    const root = tempDir();
    mkdirSync(join(root, "docs", "specs"), { recursive: true });
    mkdirSync(join(root, ".issue-pilot"));
    symlinkSync(join(root, "docs", "specs"), join(root, SPEC_DIR), "junction");
    await createSpecFileStore().write(root, "PAG-42", content);
    expect(readFileSync(join(root, "docs", "specs", "PAG-42", SPEC_FILE), "utf8")).toBe("# Spec\n");
  });

  it.skipIf(process.platform === "win32")(
    "arquivo da spec que é link para fora do repositório (ou link quebrado): recusa",
    async () => {
      const root = tempDir();
      const outside = tempDir();
      const dir = join(root, SPEC_DIR, "PAG-42");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(outside, "alvo.md"), "não mexa\n");
      symlinkSync(join(outside, "alvo.md"), join(dir, SPEC_FILE));
      const store = createSpecFileStore();
      const content = { specMd: "# Spec\n", planJson: "{}\n" };
      await expect(store.write(root, "PAG-42", content)).rejects.toBeInstanceOf(
        SpecPathOutsideRepositoryError,
      );
      expect(readFileSync(join(outside, "alvo.md"), "utf8")).toBe("não mexa\n");
      rmSync(join(dir, SPEC_FILE));
      symlinkSync(join(outside, "nao-existe.md"), join(dir, SPEC_FILE));
      await expect(store.write(root, "PAG-42", content)).rejects.toBeInstanceOf(
        SpecPathOutsideRepositoryError,
      );
      expect(existsSync(join(outside, "nao-existe.md"))).toBe(false);
    },
  );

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
