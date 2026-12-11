// Arquivos da spec no repositório local do dev (ADR-0003; feature 011): `.issue-pilot/specs/<chave>/spec.md` e
// `plan.json`, sempre na raiz do repositório. Quem grava é a ferramenta `save_spec`, só depois de o servidor
// aceitar a versão; o `approve_checkpoint` os relê para comparar com a versão registrada.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
