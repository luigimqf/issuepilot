// Remote `origin` do repositório local do dev.
import { execFile } from "node:child_process";

/** `git remote get-url origin` na pasta do projeto; nulo se não é um repositório ou não tem `origin`. */
export function readOrigin(projectDir: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["remote", "get-url", "origin"],
      { cwd: projectDir, timeout: 10_000, windowsHide: true },
      (error, stdout) => {
        const url = stdout.trim();
        resolve(error || !url ? null : url);
      },
    );
  });
}

/**
 * Raiz do repositório da pasta (`git rev-parse --show-toplevel`); nulo fora de um repositório. O Claude Code
 * pode estar aberto numa subpasta (monorepo): o `CLAUDE.md` é sempre o da raiz.
 */
export function readRepositoryRoot(projectDir: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd: projectDir, timeout: 10_000, windowsHide: true },
      (error, stdout) => {
        const root = stdout.trim();
        resolve(error || !root ? null : root);
      },
    );
  });
}

/**
 * Tira usuário e senha embutidos numa URL de remote (`https://ana:token@host/...`): credencial do Git do
 * dev nunca é enviada à API. A forma `git@host:dono/repo` não leva segredo e fica como está.
 */
export function withoutCredentials(remote: string): string {
  if (!remote.includes("://")) return remote;
  try {
    const url = new URL(remote);
    if (url.protocol !== "http:" && url.protocol !== "https:") return remote;
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return remote;
  }
}
