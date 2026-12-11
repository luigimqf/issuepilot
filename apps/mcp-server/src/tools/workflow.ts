// transition_issue e add_issue_comment (feature 009): a tarefa muda de estado pela máquina de estados do
// servidor (`POST /issues/{issueKey}/transitions`) e os comentários vão para a fila que publica no issue
// tracker (`POST /issues/{issueKey}/comments`). O plugin não decide nada: só repassa e mostra o resultado.
import {
  ISSUE_LIMITS,
  issueKeySchema,
  issueStateSchema,
  WORKFLOW_MESSAGES,
  type Issue,
} from "@issue-pilot/contracts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApiRequestError } from "../api-client.js";
import { MESSAGES, ToolError } from "../messages.js";
import { agentParam, guarded, text, type ToolDeps } from "./shared.js";

const issueKey = issueKeySchema.describe("Chave da tarefa no issue tracker (ex. PAG-42).");

export function registerWorkflowTools(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    "transition_issue",
    {
      description:
        "Move a tarefa para outro estado da pipeline. O servidor valida a transição pela máquina de estados e pelo ator (o dev ou o agente informado em `agent`) e sincroniza o status no issue tracker depois.",
      inputSchema: {
        issueKey,
        to: issueStateSchema.describe("Estado de destino (ex. spec_generating)."),
        reason: z
          .string()
          .max(ISSUE_LIMITS.transitionReason)
          .optional()
          .describe("Motivo da transição, gravado na auditoria."),
        ...agentParam,
      },
    },
    ({ issueKey: key, to, reason, agent }) =>
      guarded(deps, "pipeline", async () => {
        const { token } = await deps.session.require("pipeline");
        try {
          const issue = await deps.api.request<Issue>("POST", `/issues/${key}/transitions`, {
            token,
            agent,
            body: { to, ...(reason ? { reason } : {}) },
          });
          deps.contexts.updateState(issue);
          return text(MESSAGES.transitioned(issue.key, issue.state));
        } catch (error) {
          // 403 da transição (é de outro ator) não é falta de permissão na pipeline: vale o texto da API.
          if (
            error instanceof ApiRequestError &&
            error.status === 403 &&
            error.apiMessage === WORKFLOW_MESSAGES.actorNotAllowed
          ) {
            throw new ToolError(error.apiMessage);
          }
          throw error;
        }
      }),
  );

  server.registerTool(
    "add_issue_comment",
    {
      description:
        "Comenta na tarefa do issue tracker. O comentário é enfileirado no servidor e publicado em seguida.",
      inputSchema: {
        issueKey,
        body: z.string().min(1).max(ISSUE_LIMITS.commentBody).describe("Texto do comentário."),
        ...agentParam,
      },
    },
    ({ issueKey: key, body, agent }) =>
      guarded(deps, "pipeline", async () => {
        const { token } = await deps.session.require("pipeline");
        await deps.api.request<null>("POST", `/issues/${key}/comments`, {
          token,
          agent,
          body: { body },
        });
        return text(MESSAGES.commentQueued(key));
      }),
  );
}
