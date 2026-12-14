import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ApiClient } from "./api-client.js";
import { ConfigError, loadConfig, type McpConfig } from "./config.js";
import { IssueContextCache } from "./context-cache.js";
import { readOrigin } from "./git.js";
import { createLocalEnvironment, type LocalEnvironment } from "./local-checks.js";
import { Session } from "./session.js";
import { createSpecFileStore, type SpecFileStore } from "./spec-files.js";
import { createTokenStore, type TokenStore } from "./token-store/index.js";
import { registerHealthTools } from "./tools/health.js";
import { registerFeedbackTools } from "./tools/feedback.js";
import { registerIssueTools } from "./tools/issues.js";
import { registerKnowledgeTool } from "./tools/knowledge.js";
import { registerLoginTools } from "./tools/login.js";
import { registerPendingTools } from "./tools/pending.js";
import { registerRulesTool } from "./tools/rules.js";
import { registerSpecTools } from "./tools/specs.js";
import { registerWorkflowTools } from "./tools/workflow.js";
import type { ToolDeps } from "./tools/shared.js";
import { PLUGIN_VERSION } from "./version.js";

/** Dependências substituíveis (os testes injetam a API, o cofre e o remote do Git). */
export interface ServerDeps {
  config: McpConfig;
  fetch: typeof fetch;
  store: TokenStore;
  readOrigin: (projectDir: string) => Promise<string | null>;
  sleep: (ms: number) => Promise<void>;
  /** Relógio em milissegundos (os testes o simulam junto com o sleep). */
  now: () => number;
  /** Máquina do dev: CLAUDE.md da raiz e executáveis do PATH (os testes passam um ambiente simulado). */
  local: LocalEnvironment;
  /** Arquivos da spec no repositório local (os testes passam uma implementação em memória). */
  specFiles: SpecFileStore;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Servidor MCP do issue-pilot (stdio, iniciado pelo `.mcp.json` do plugin). Toda ferramenta chama a API
 * (`MCP_API_URL`) com o token do dev: o tenant e as permissões vêm do token, nunca do cliente.
 */
export function createServer(overrides: Partial<ServerDeps> = {}): McpServer {
  const config = overrides.config ?? loadConfig();
  const api = new ApiClient(config.apiUrl, overrides.fetch ?? fetch);
  const store = overrides.store ?? createTokenStore(config);
  const origin = overrides.readOrigin ?? readOrigin;
  const now = overrides.now ?? Date.now;
  const deps: ToolDeps = {
    api,
    session: new Session(api, store, () => origin(config.projectDir), now),
    clientLabel: config.clientLabel,
    sleep: overrides.sleep ?? realSleep,
    now,
    pluginVersion: config.pluginVersion ?? PLUGIN_VERSION,
    projectDir: config.projectDir,
    local: overrides.local ?? createLocalEnvironment(),
    specFiles: overrides.specFiles ?? createSpecFileStore(),
    contexts: new IssueContextCache(now),
  };

  const server = new McpServer({ name: "issue-pilot", version: PLUGIN_VERSION });
  registerLoginTools(server, deps);
  registerKnowledgeTool(server, deps);
  registerRulesTool(server, deps);
  registerHealthTools(server, deps);
  registerWorkflowTools(server, deps);
  registerIssueTools(server, deps);
  registerSpecTools(server, deps);
  registerFeedbackTools(server, deps);
  registerPendingTools(server, deps);
  return server;
}

export { ConfigError };
