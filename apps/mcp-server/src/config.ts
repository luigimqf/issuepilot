// Configuração do MCP server a partir do ambiente (as variáveis vêm do `.mcp.json` do plugin).
import { homedir, hostname } from "node:os";
import { join } from "node:path";

export interface McpConfig {
  /** Base da API (`MCP_API_URL`), sem barra final. */
  apiUrl: string;
  /** Onde o token fica: cofre do sistema (com arquivo como alternativa) ou só arquivo. */
  tokenStore: "keychain" | "file";
  /** Pasta do arquivo de credenciais (`ISSUE_PILOT_CONFIG_DIR`; padrão `~/.issue-pilot`). */
  configDir: string;
  /** Repositório local do dev (`CLAUDE_PROJECT_DIR`, que o Claude Code exporta; senão a pasta atual). */
  projectDir: string;
  /** Rótulo da máquina mostrado em "Meus dispositivos" (hostname). */
  clientLabel: string;
  /**
   * Versão do plugin informada à API. Só difere da real nos testes (`MCP_PLUGIN_VERSION_OVERRIDE`, aceita só
   * com `NODE_ENV=test`), para simular um plugin fora da faixa suportada.
   */
  pluginVersion?: string;
  /** Endereço do osv.dev simulado (`OSV_API_URL`, aceita só com `NODE_ENV=test`); sem ela, o real. */
  osvUrl?: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const raw = env.MCP_API_URL?.trim();
  if (!raw) throw new ConfigError("MCP_API_URL não está definida na configuração do plugin.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("MCP_API_URL não é um endereço válido.");
  }
  // O token de CLI vai em toda requisição: fora da própria máquina, só por HTTPS.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))) {
    throw new ConfigError("MCP_API_URL precisa usar HTTPS.");
  }

  const tokenStore = env.ISSUE_PILOT_TOKEN_STORE?.trim() || "keychain";
  if (tokenStore !== "keychain" && tokenStore !== "file") {
    throw new ConfigError("ISSUE_PILOT_TOKEN_STORE aceita keychain ou file.");
  }

  const versionOverride = env.MCP_PLUGIN_VERSION_OVERRIDE?.trim();
  if (versionOverride && env.NODE_ENV !== "test") {
    throw new ConfigError("MCP_PLUGIN_VERSION_OVERRIDE só é aceita com NODE_ENV=test.");
  }

  const osvUrl = env.OSV_API_URL?.trim();
  if (osvUrl && env.NODE_ENV !== "test") {
    throw new ConfigError("OSV_API_URL só é aceita com NODE_ENV=test.");
  }

  return {
    ...(osvUrl ? { osvUrl } : {}),
    ...(versionOverride ? { pluginVersion: versionOverride } : {}),
    apiUrl: raw.replace(/\/+$/, ""),
    tokenStore,
    configDir: env.ISSUE_PILOT_CONFIG_DIR?.trim() || join(homedir(), ".issue-pilot"),
    projectDir: env.CLAUDE_PROJECT_DIR?.trim() || process.cwd(),
    clientLabel: (hostname() || "terminal").slice(0, 120),
  };
}
