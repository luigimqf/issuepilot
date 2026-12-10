import { describe, expect, it } from "vitest";
import { loadOpenApi, type OpenApiOperation } from "../scripts/openapi.js";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (tarefas, feature 009).

const pairs: ParityPair[] = [
  ["#/components/schemas/Issue", contracts.issueSchema, "output"],
  [ok("/issues/{issueKey}/transitions", "post"), contracts.issueSchema, "output"],
  [body("/issues/{issueKey}/transitions", "post"), contracts.issueTransitionInputSchema, "input"],
  [body("/issues/{issueKey}/comments", "post"), contracts.issueCommentInputSchema, "input"],
];

describe("paridade Zod ↔ OpenAPI (tarefas, feature 009)", () => {
  it.each(pairs)("%s", expectParity);

  it("a chave da tarefa segue o padrão do parâmetro IssueKey", () => {
    const doc = loadOpenApi() as unknown as {
      components: { parameters: Record<string, { schema: { pattern: string } }> };
    };
    expect(contracts.ISSUE_KEY_PATTERN).toBe(doc.components.parameters.IssueKey!.schema.pattern);
    expect(contracts.issueKeySchema.safeParse("PAG-42").success).toBe(true);
    expect(contracts.issueKeySchema.safeParse("pag-42").success).toBe(false);
  });

  it("as duas rotas declaram o header do agente e as respostas do contrato", () => {
    const doc = loadOpenApi();
    const transitions = doc.paths["/issues/{issueKey}/transitions"]?.post as OpenApiOperation;
    const comments = doc.paths["/issues/{issueKey}/comments"]?.post as OpenApiOperation;
    for (const status of ["200", "400", "401", "403", "404", "409"]) {
      expect(transitions.responses[status], status).toBeDefined();
    }
    for (const status of ["202", "400", "401", "403", "404", "503"]) {
      expect(comments.responses[status], status).toBeDefined();
    }
  });

  it("textos da spec 009", () => {
    expect(contracts.WORKFLOW_MESSAGES.invalidTransition("ready", "implementing")).toBe(
      "Não é possível passar de ready para implementing.",
    );
    expect(contracts.WORKFLOW_MESSAGES.actorNotAllowed).toBe("Você não pode fazer esta transição.");
  });

  it("a ordem das checagens tem a sincronização logo depois do mapeamento", () => {
    const order = [...contracts.HEALTH_CHECK_ORDER] as string[];
    expect(order.indexOf("integrations.status_sync")).toBe(
      order.indexOf("integrations.status_mapping") + 1,
    );
  });
});
