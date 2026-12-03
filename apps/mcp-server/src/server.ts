import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * Servidor MCP do issue-pilot. Sem ferramentas no esqueleto: chegam com a feature 007
 * (login do CLI) e seguintes, sempre chamando a API (MCP_API_URL) com o token do dev.
 */
export function createServer(): McpServer {
  return new McpServer({ name: "issue-pilot", version: "0.0.0" });
}
