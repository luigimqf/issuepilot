#!/usr/bin/env node
// Programa do hook `PreToolUse` do plugin (plugin/hooks/hooks.json; feature 013). Lê do stdin a chamada que o
// Claude Code vai fazer e sai com 2, e o motivo no stderr, para barrar. Qualquer outra saída deixa o comando
// rodar. Usa o mesmo cliente da API, o mesmo cofre e o mesmo endereço do MCP server.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { IssueStatus } from "@issue-pilot/contracts";
import { ApiClient } from "./api-client.js";
import { loadConfig } from "./config.js";
import { decideHook, HOOK_DEADLINES_MS } from "./hook/decide.js";
import { specDirOf } from "./spec-files.js";
import { createTokenStore } from "./token-store/index.js";

/** O mesmo padrão do `.mcp.json` do plugin (o hook não recebe o `env` de lá). */
const DEFAULT_API_URL = "http://localhost:3000/api";

async function readStdin(): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return null;
  }
}

/** Saída do Git; nula se ele recusou ou passou do prazo. */
const readGit = (dir: string, args: string[]) =>
  new Promise<string | null>((resolve) => {
    execFile(
      "git",
      args,
      { cwd: dir, timeout: HOOK_DEADLINES_MS.git, windowsHide: true },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });

/** Uma leitura do cofre só, mesmo com várias tarefas a consultar. */
let session: Promise<{ api: ApiClient; token: string }> | undefined;
async function openSession() {
  const config = loadConfig({
    ...process.env,
    MCP_API_URL: process.env.MCP_API_URL?.trim() || DEFAULT_API_URL,
  });
  const token = await createTokenStore(config).get();
  if (!token) throw new Error("sem login");
  return { api: new ApiClient(config.apiUrl, fetch, HOOK_DEADLINES_MS.status), token };
}

/** O cofre do sistema tem prazo próprio, maior que o do hook: aqui vale o da consulta inteira. */
function withinDeadline<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("sem resposta")), HOOK_DEADLINES_MS.status);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

const firstLine = (output: string | null) => output?.trim() || null;

const reason = await decideHook(await readStdin(), {
  currentBranch: async (dir) => firstLine(await readGit(dir, ["branch", "--show-current"])),
  localBranches: async (dir) =>
    // `refname:short` daria `heads/x` se houvesse uma tag com o mesmo nome.
    ((await readGit(dir, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"])) ?? "")
      .split(/\r?\n/)
      .filter(Boolean),
  async hasLocalSpec(dir, issueKey, branch) {
    const root = firstLine(await readGit(dir, ["rev-parse", "--show-toplevel"]));
    if (!root) return false;
    const inFolder = await stat(path.join(root, specDirOf(issueKey))).then(
      (info) => info.isDirectory(),
      () => false,
    );
    // Com outra branch aberta, a spec está só no commit da branch da tarefa.
    const inBranch = `refs/heads/${branch}:${specDirOf(issueKey).replace(/\/$/, "")}`;
    return inFolder || (await readGit(root, ["cat-file", "-e", inBranch])) !== null;
  },
  status: (issueKey) =>
    withinDeadline(
      (session ??= openSession()).then(({ api, token }) =>
        api.request<IssueStatus>("GET", `/issues/${issueKey}/status`, { token }),
      ),
    ),
});

// Sai na hora: uma leitura do cofre ou do Git que passou do prazo seguraria o processo. O `exit` espera o texto ser
// escrito, porque no Windows a escrita num pipe é assíncrona.
if (reason) process.stderr.write(`${reason}\n`, () => process.exit(2));
else process.exit(0);
