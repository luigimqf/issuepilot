#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, createServer } from "./server.js";

// Transporte stdio: o stdout é o canal do protocolo; logs só no stderr (e nunca o token).
try {
  const server = createServer();
  await server.connect(new StdioServerTransport());
} catch (error) {
  console.error(
    error instanceof ConfigError
      ? `issue-pilot: ${error.message}`
      : "issue-pilot: o servidor MCP não iniciou.",
  );
  process.exit(1);
}
