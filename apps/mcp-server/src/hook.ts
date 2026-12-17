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
import { createGitWorkspace } from "./git-workspace.js";
import { readRepositoryRoot } from "./git.js";
import { decideHook } from "./hook/decide.js";
import { specDirOf } from "./spec-files.js";
import { createTokenStore } from "./token-store/index.js";

/** O mesmo padrão do `.mcp.json` do plugin (o hook não recebe o `env` de lá). */
const DEFAULT_API_URL = "http://localhost:3000/api";
/** Abaixo do prazo do hook (15 s em hooks.json), para o texto do bloqueio chegar ao dev. */
const API_TIMEOUT_MS = 8_000;

async function readStdin(): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return null;
  }
}

const localBranches = (dir: string) =>
  new Promise<string[]>((resolve) => {
    execFile(
      "git",
      ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
      { cwd: dir, timeout: 5_000, windowsHide: true },
      (error, stdout) => resolve(error ? [] : stdout.split(/\r?\n/).filter(Boolean)),
    );
  });

const git = createGitWorkspace();

const reason = await decideHook(await readStdin(), {
  currentBranch: (dir) => git.currentBranch(dir),
  localBranches,
  async hasLocalSpec(dir, issueKey) {
    const root = await readRepositoryRoot(dir);
    if (!root) return false;
    return stat(path.join(root, specDirOf(issueKey))).then(
      (info) => info.isDirectory(),
      () => false,
    );
  },
  async status(issueKey) {
    const config = loadConfig({
      ...process.env,
      MCP_API_URL: process.env.MCP_API_URL?.trim() || DEFAULT_API_URL,
    });
    const token = await createTokenStore(config).get();
    if (!token) throw new Error("sem login");
    const api = new ApiClient(config.apiUrl, fetch, API_TIMEOUT_MS);
    return api.request<IssueStatus>("GET", `/issues/${issueKey}/status`, { token });
  },
});

if (reason) {
  process.stderr.write(`${reason}\n`);
  process.exitCode = 2;
}
