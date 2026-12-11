// Texto julgado na validação de conflito de uma versão de spec (feature 011, revisão independente): a API o
// monta no `save_spec` e o MCP server na pré-checagem; os dois precisam chegar ao mesmo texto.
import { describe, expect, it } from "vitest";
import { specConflictText } from "../src/index.js";

const criteria = [
  { code: "AC-1", text: "Gera o QR Code." },
  { code: "AC-2", text: "Libera o pedido." },
];

describe("specConflictText", () => {
  it("a spec, depois os critérios e as tarefas novas, com os critérios cobertos e os testes", () => {
    const text = specConflictText({
      contentMd: "# Spec\r\n\r\n## Plano\r\n\r\n",
      acceptanceCriteria: criteria,
      planTasks: [
        {
          code: "T-3",
          action: "add",
          description: "Gravar o pagamento.",
          coversAcceptanceCriteria: ["AC-1", "AC-2"],
          expectedTests: "Teste de integração.",
        },
        { code: "T-1", action: "invalidate" },
        { code: "T-2", action: "keep" },
      ],
    });
    expect(text).toBe(
      [
        "# Spec\n\n## Plano",
        "",
        "---",
        "Critérios de aceite desta versão:",
        "- AC-1: Gera o QR Code.",
        "- AC-2: Libera o pedido.",
        "",
        "Tarefas novas do plano nesta versão:",
        "- T-3 (AC-1, AC-2): Gravar o pagamento. Testes: Teste de integração.",
      ].join("\n"),
    );
  });

  it("sem tarefa nova, só os critérios; CRLF não muda o texto", () => {
    const lf = specConflictText({ contentMd: "# Spec\n", acceptanceCriteria: criteria, planTasks: [] });
    const crlf = specConflictText({
      contentMd: "# Spec\r\n",
      acceptanceCriteria: criteria,
      planTasks: [{ code: "T-1", action: "keep" }],
    });
    expect(lf).toBe(crlf);
    expect(lf).not.toContain("Tarefas novas");
  });
});
