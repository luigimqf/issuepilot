// submit_feedback e request_override (feature 012): as ferramentas do comando `/issue-pilot:feedback`. São de
// pipeline (`pipeline.execute` no projeto do repositório local). O veredito é sempre do servidor: a ferramenta
// só envia o texto e mostra o resultado. O título da regra, o nome do documento e as explicações são conteúdo
// do tenant e texto do modelo: saem num bloco de dados.
import {
  FEEDBACK_LIMITS,
  FEEDBACK_MESSAGES,
  issueKeySchema,
  type Feedback,
  type Override,
} from "@issue-pilot/contracts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ToolError } from "../messages.js";
import { dataBlock, guarded, text, type ToolDeps } from "./shared.js";

const issueKey = issueKeySchema.describe("Chave da tarefa no issue tracker (ex. PAG-42).");

/** O que o agente faz depois de um feedback aceito: a mensagem para o dev só sai do `save_spec`. */
function acceptedInstructions(feedback: Feedback): string {
  const where =
    feedback.checkpoint === "implementation"
      ? "A tarefa continua em impl_review até a versão ser salva: não chame transition_issue."
      : "A tarefa já foi para spec_generating: não chame transition_issue.";
  return [
    `Feedback aceito pelo servidor (feedbackId: ${feedback.id}). ${where}`,
    "Agora escreva a nova versão da spec só com o que este feedback muda (delta: tarefas novas com `add`, tarefas que deixam de valer com `invalidate`) e salve com save_spec, passando este feedbackId. O texto para o dev sai do save_spec.",
  ].join("\n");
}

function rejectedReport(feedback: Feedback): string {
  const blocking = feedback.conflicts.filter((conflict) => conflict.severity === "blocker");
  // Só regra de aviso: o caminho é a justificativa, não o override.
  if (blocking.length === 0) return FEEDBACK_MESSAGES.warningNeedsJustification;
  const block = dataBlock(
    "conflitos",
    "Veredito do servidor",
    blocking.map((conflict) => FEEDBACK_MESSAGES.rejectedLine(conflict)),
  );
  return `${block}\n${FEEDBACK_MESSAGES.rejectedClosing}`;
}

function scopeChangeReport(feedback: Feedback): string {
  const scope = feedback.scopeChange;
  const message = FEEDBACK_MESSAGES.scopeChange(scope?.affectedAcceptanceCriteria ?? []);
  return scope?.explanation
    ? `${message}\n${dataBlock("mudanca-de-escopo", "Explicação do servidor", [scope.explanation])}`
    : message;
}

export function registerFeedbackTools(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    "submit_feedback",
    {
      description:
        "Envia um feedback do dev sobre a spec (checkpoint 1) ou a implementação (checkpoint 2) de uma tarefa. O servidor confere o texto contra as regras da empresa, a base de conhecimento e os critérios de aceite, e responde: aceito (aí a nova versão da spec é escrita e salva com save_spec e o feedbackId), recusado por conflito, ou mudança de escopo (a tarefa volta ao PO). Envie o texto do dev como ele escreveu.",
      inputSchema: {
        issueKey,
        body: z
          .string()
          .max(FEEDBACK_LIMITS.body)
          .describe("O feedback, como o dev escreveu entre aspas."),
        justification: z
          .string()
          .max(FEEDBACK_LIMITS.warningJustification)
          .optional()
          .describe("O motivo do --justify, quando o dev o informou (regra de aviso)."),
      },
    },
    ({ issueKey: key, body, justification }) =>
      guarded(deps, "pipeline", async () => {
        const { token, repository } = await deps.session.require("pipeline");
        if (body.trim() === "") throw new ToolError(FEEDBACK_MESSAGES.empty);
        let feedback: Feedback;
        try {
          feedback = await deps.api.request<Feedback>("POST", `/issues/${key}/feedback`, {
            token,
            body: {
              repositoryId: repository!.repositoryId,
              body,
              ...(justification !== undefined ? { warningJustification: justification } : {}),
            },
          });
        } finally {
          // O estado da tarefa e o que há a aplicar podem ter mudado: o contexto guardado não vale mais.
          deps.contexts.forget(key);
        }
        switch (feedback.outcome) {
          case "accepted":
            return text(acceptedInstructions(feedback));
          case "scope_change":
            return text(scopeChangeReport(feedback));
          default:
            return text(rejectedReport(feedback));
        }
      }),
  );

  server.registerTool(
    "request_override",
    {
      description:
        "Pede override do último feedback do dev recusado por conflito nesta tarefa (`--request-override`). Um Tech Lead ou Admin decide no console; a ferramenta só registra o pedido com a justificativa do dev.",
      inputSchema: {
        issueKey,
        justification: z
          .string()
          .min(FEEDBACK_LIMITS.overrideJustificationMin)
          .max(FEEDBACK_LIMITS.overrideJustification)
          .describe("A justificativa do dev, como ele escreveu entre aspas."),
      },
    },
    ({ issueKey: key, justification }) =>
      guarded(deps, "pipeline", async () => {
        const { token, me } = await deps.session.require("pipeline");
        // Do mais novo para o mais antigo: o primeiro recusado por conflito que é do próprio dev.
        const { data } = await deps.api.request<{ data: Feedback[] }>(
          "GET",
          `/issues/${key}/feedback`,
          { token },
        );
        const last = data.find(
          (item) => item.outcome === "rejected_conflict" && item.author?.id === me.user.id,
        );
        if (!last) throw new ToolError(FEEDBACK_MESSAGES.nothingToOverride(key));
        await deps.api.request<{ data: Override[] }>("POST", `/feedback/${last.id}/overrides`, {
          token,
          body: { justification },
        });
        return text(FEEDBACK_MESSAGES.overrideRequested);
      }),
  );
}
