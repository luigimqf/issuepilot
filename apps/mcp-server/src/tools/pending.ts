// Ferramentas das próximas features (013 e 014): registradas com a verificação comum (login, tenant ativo,
// permissão); a implementação de cada uma chega com a feature que a usa. `transition_issue` e
// `add_issue_comment` saíram daqui na feature 009 (tools/workflow.ts), `list_issues` na 010
// (tools/issues.ts) e `get_issue_context`, `check_rule_conflict` e `save_spec` na 011 (tools/specs.ts).
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MESSAGES, type ToolKind } from "../messages.js";
import { agentParam, guarded, text, type ToolDeps } from "./shared.js";

const issueKey = z
  .string()
  .max(64)
  .optional()
  .describe("Chave da tarefa no issue tracker (ex. PAG-42).");

const PENDING_TOOLS: ReadonlyArray<{
  name: string;
  kind: ToolKind;
  feature: string;
  description: string;
}> = [
  {
    name: "open_pull_request",
    kind: "pipeline",
    feature: "014",
    description: "Abre o pull request draft da tarefa.",
  },
  {
    name: "record_gate_result",
    kind: "pipeline",
    feature: "013",
    description: "Registra o resultado de um quality gate.",
  },
];

export function registerPendingTools(server: McpServer, deps: ToolDeps): void {
  for (const tool of PENDING_TOOLS) {
    server.registerTool(
      tool.name,
      {
        description: `${tool.description} Ainda não disponível nesta versão do plugin (chega com a feature ${tool.feature}).`,
        // Entrada aberta: o esquema de cada ferramenta é definido pela feature que a implementa.
        inputSchema: z.object({ issueKey, ...agentParam }).passthrough().shape,
      },
      () =>
        guarded(deps, tool.kind, async () => {
          await deps.session.require(tool.kind);
          return text(MESSAGES.toolUnavailable, true);
        }),
    );
  }
}
