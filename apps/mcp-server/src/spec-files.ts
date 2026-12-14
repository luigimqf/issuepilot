// Arquivos da spec no repositório local do dev (ADR-0003; feature 011): `.issue-pilot/specs/<chave>/spec.md` e
// `plan.json`, sempre na raiz do repositório. Quem grava é a ferramenta `save_spec`, só depois de o servidor
// aceitar a versão; o `approve_checkpoint` os relê para comparar com a versão registrada.
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

export const SPEC_DIR = ".issue-pilot/specs";
export const SPEC_FILE = "spec.md";
export const PLAN_FILE = "plan.json";

/** Pasta da spec da tarefa, relativa à raiz do repositório (para os textos mostrados ao dev). */
export const specDirOf = (issueKey: string) => `${SPEC_DIR}/${issueKey}/`;

export interface SpecFileContent {
  specMd: string;
  /** Texto do `plan.json`, como vai para o arquivo. */
  planJson: string;
}

/** O que as ferramentas da spec usam da máquina do dev (os testes injetam uma implementação em memória). */
export interface SpecFileStore {
  /** Os dois arquivos da tarefa; nulo no que não existe. `issueKey` já vem validada pelo esquema da ferramenta. */
  read(root: string, issueKey: string): Promise<{ specMd: string | null; planJson: string | null }>;
  write(root: string, issueKey: string, content: SpecFileContent): Promise<void>;
  /** Último commit que mexeu no arquivo (`git log -1`); nulo se ele nunca entrou num commit. */
  lastCommit(root: string, file: string): Promise<string | null>;
}

/**
 * O caminho de `.issue-pilot/specs/<chave>/` (ou um dos arquivos) passa por um link simbólico para fora do
 * repositório: um link commitado levaria a gravação para fora da pasta do dev. Nada é gravado.
 */
export class SpecPathOutsideRepositoryError extends Error {
  constructor() {
    super("O caminho da spec sai do repositório por um link simbólico.");
    this.name = "SpecPathOutsideRepositoryError";
  }
}

/**
 * Recusa se `target` existe e, resolvidos os links, fica fora de `realRoot`. Link quebrado também é recusado:
 * gravar nele criaria o alvo, que pode estar fora. Caminho que não existe passa (será criado dentro do pai,
 * já conferido).
 */
async function assertInside(realRoot: string, target: string): Promise<void> {
  let real: string;
  try {
    real = await realpath(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const link = await lstat(target).catch(() => null);
    if (link) throw new SpecPathOutsideRepositoryError();
    return;
  }
  const relative = path.relative(realRoot, real);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new SpecPathOutsideRepositoryError();
  }
}

const readOrNull = async (file: string): Promise<string | null> => {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
};

export function createSpecFileStore(): SpecFileStore {
  const dirOf = (root: string, issueKey: string) => path.join(root, SPEC_DIR, issueKey);
  return {
    async read(root, issueKey) {
      const dir = dirOf(root, issueKey);
      return {
        specMd: await readOrNull(path.join(dir, SPEC_FILE)),
        planJson: await readOrNull(path.join(dir, PLAN_FILE)),
      };
    },
    async write(root, issueKey, content) {
      const dir = dirOf(root, issueKey);
      // Cada pasta do caminho e os dois arquivos, antes de criar qualquer coisa: o `mkdir` recursivo e o
      // `writeFile` seguem links.
      const realRoot = await realpath(root);
      const parts = [...SPEC_DIR.split("/"), issueKey];
      for (let i = 1; i <= parts.length; i += 1) {
        await assertInside(realRoot, path.join(root, ...parts.slice(0, i)));
      }
      for (const file of [SPEC_FILE, PLAN_FILE]) await assertInside(realRoot, path.join(dir, file));
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, SPEC_FILE), content.specMd, "utf8");
      await writeFile(path.join(dir, PLAN_FILE), content.planJson, "utf8");
    },
    lastCommit(root, file) {
      return new Promise((resolve) => {
        execFile(
          "git",
          ["log", "-1", "--format=%H", "--", file],
          { cwd: root, timeout: 10_000, windowsHide: true },
          (error, stdout) => {
            const sha = stdout.trim();
            resolve(error || !/^[0-9a-f]{7,64}$/i.test(sha) ? null : sha);
          },
        );
      });
    },
  };
}
