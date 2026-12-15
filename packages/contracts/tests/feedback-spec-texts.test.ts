// Textos do feedback, do override e da mudança de escopo × a tabela "Textos da interface" da spec 012.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FEEDBACK_MESSAGES } from "../src/index.js";

const SPEC = resolve(import.meta.dirname, "../../../specs/features/012-feedback-conflito/spec.md");

/** Texto da linha da tabela cujo "Onde" começa com `where`. */
function specText(where: string): string {
  const text = readFileSync(SPEC, "utf8");
  const section = text.slice(text.indexOf("## Textos da interface"));
  const rows = section
    .slice(0, section.indexOf("## Decisões registradas"))
    .split(/\r?\n/)
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .filter((cells) => cells[1] === where || cells[1]?.startsWith(`${where} (`));
  expect(rows.length, where).toBe(1);
  return rows[0]![2]!;
}

const fill = (template: string, values: Record<string, string>) =>
  Object.entries(values).reduce((text, [key, value]) => text.split(`{${key}}`).join(value), template);

const M = FEEDBACK_MESSAGES;
const rule = { regra: "Nunca registrar dados pessoais em logs", versão: "3", n: "3" };

describe("textos × tabela da spec 012", () => {
  it("feedback aceito, com o plural das tarefas", () => {
    expect(M.accepted(2, 1, 1)).toBe("Feedback aceito. Spec v2 gerada: 1 tarefa nova, 1 invalidada.");
    expect(M.accepted(3, 2, 0)).toBe("Feedback aceito. Spec v3 gerada: 2 tarefas novas, 0 invalidadas.");
    expect(specText("Aceito")).toBe(
      "Feedback aceito. Spec v{n} gerada: {novas} tarefa(s) nova(s), {invalidadas} invalidada(s).",
    );
  });

  it("recusa por regra e por documento", () => {
    expect(
      M.rejected([{ source: "rule", ruleTitle: rule.regra, ruleVersion: 3, explanation: "Loga o CPF." }]),
    ).toBe(fill(specText("Recusado"), { ...rule, explicação: "Loga o CPF." }));
    expect(
      M.rejected([
        {
          source: "document",
          document: { title: "politica-lgpd.pdf", version: 2 },
          explanation: "Envia o CPF a terceiros.",
        },
      ]),
    ).toBe(
      fill(specText("Recusado por documento"), {
        título: "politica-lgpd.pdf",
        n: "2",
        explicação: "Envia o CPF a terceiros.",
      }),
    );
    // Mais de um conflito: uma linha por conflito e o fecho uma vez.
    expect(
      M.rejected([
        { source: "rule", ruleTitle: "Regra A", ruleVersion: 1, explanation: "Motivo A." },
        { source: "rule", ruleTitle: "Regra B", ruleVersion: 2, explanation: "Motivo B." },
      ]),
    ).toBe(
      [
        'Feedback recusado: conflita com a regra "Regra A" (v1). Motivo A.',
        'Feedback recusado: conflita com a regra "Regra B" (v2). Motivo B.',
        "Você pode reformular ou pedir override.",
      ].join("\n"),
    );
  });

  it("textos fixos do CLI e da API", () => {
    expect(M.warningNeedsJustification).toBe(specText("Warning sem justificativa"));
    expect(M.overrideRequested).toBe(specText("Override pedido"));
    expect(M.requesterCannotDecide).toBe(specText("Quem pediu aprova"));
    expect(M.wrongState).toBe(specText("Fora de checkpoint"));
    expect(M.empty).toBe(specText("Vazio"));
    expect(M.notInCheckpoint).toBe(specText("Override fora do checkpoint"));
    expect(M.overrideSuperseded).toBe(specText("Override de feedback que perdeu a vez"));
    expect(M.overrideAlreadyRequested).toBe(specText("Override já pedido"));
    expect(M.overrideAlreadyDecided).toBe(specText("Pedido já decidido"));
    expect(M.conflictCheckUnavailable).toBe(specText("Validação indisponível"));
    expect(M.notOverridable).toBe(specText("Feedback sem conflito"));
    expect(M.notApplicable).toBe(specText("Feedback não aplicável"));
    expect(M.checkNoConflict).toBe(specText("Checagem — sem conflito"));
    expect(M.checkWarningLine("Regra A", 2, "Motivo.")).toBe(
      fill(specText("Checagem — regra de aviso"), { regra: "Regra A", versão: "2", explicação: "Motivo." }),
    );
    expect(M.checkScopeLine(["AC-2"], "Remove o AC-2.")).toBe(
      fill(specText("Checagem — mudança de escopo"), { ACs: "AC-2", explicação: "Remove o AC-2." }),
    );
    expect(M.scopeChangeAlreadyDecided).toBe(specText("Mudança já decidida"));
    expect(M.nothingToApply("PAG-42")).toBe(fill(specText("Sem feedback a aplicar"), { key: "PAG-42" }));
    expect(M.nothingToOverride("PAG-42")).toBe(
      fill(specText("Sem feedback recusado"), { key: "PAG-42" }),
    );
    expect(M.noSpec("PAG-42")).toBe(fill(specText("Tarefa sem spec"), { key: "PAG-42" }));
    expect(M.pendingApplication("PAG-42")).toBe(
      fill(specText("Feedback novo com outro pendente de aplicação"), { key: "PAG-42" }),
    );
  });

  it("override aplicado, negado e mudança de escopo", () => {
    expect(M.overrideApplied("Ana", 2)).toBe(fill(specText("Override aprovado"), { nome: "Ana", n: "2" }));
    expect(M.overrideDenied("Ana", "use mascaramento")).toBe(
      fill(specText("Override negado"), { nome: "Ana", nota: "use mascaramento" }),
    );
    expect(M.overrideDenied("Ana", null)).toBe("Override negado por Ana.");
    expect(M.scopeChange(["AC-2", "AC-3"])).toBe(
      fill(specText("Mudança de escopo"), { ACs: "AC-2, AC-3" }),
    );
  });

  it("avisos do status", () => {
    expect(M.statusOverridePending).toBe(specText("Status — override pendente"));
    expect(M.statusOverrideApproved("Ana", "PAG-42")).toBe(
      fill(specText("Status — override aprovado"), { nome: "Ana", key: "PAG-42" }),
    );
    expect(M.statusAcceptedPending("PAG-42")).toBe(
      fill(specText("Status — feedback aceito sem versão"), { key: "PAG-42" }),
    );
    expect(M.statusDecisionNote("Ana", "mascare o CPF")).toBe(
      fill(specText("Status — nota de quem aprovou"), { nome: "Ana", nota: "mascare o CPF" }),
    );
    expect(M.statusScopePending).toBe(specText("Status — escopo pendente"));
    expect(M.statusScopeApproved("Bia", "PAG-42")).toBe(
      fill(specText("Status — escopo aprovado"), { nome: "Bia", key: "PAG-42" }),
    );
    expect(M.statusScopeRejected("Bia", "o e-mail é exigência legal")).toBe(
      fill(specText("Status — escopo recusado"), { nome: "Bia", nota: "o e-mail é exigência legal" }),
    );
    expect(M.statusScopeRejected("Bia", null)).toBe("Mudança de escopo recusada por Bia.");
  });

  it("comentários no Jira", () => {
    expect(M.commentFeedback({ author: "Dev", checkpoint: 1, body: "usar fila" })).toBe(
      fill(specText("Comentário Jira — feedback"), { nome: "Dev", n: "1", texto: "usar fila" }),
    );
    expect(
      M.commentFeedback({ author: "Dev", checkpoint: 2, body: "lib X", justification: "streaming" }),
    ).toBe(
      [
        "Feedback de Dev (checkpoint 2): lib X",
        fill(specText("Comentário Jira — justificativa"), { motivo: "streaming" }),
      ].join("\n"),
    );
    const target = { source: "rule" as const, ruleTitle: rule.regra, ruleVersion: 3 };
    expect(M.commentOverrideRequested("Dev", target)).toBe(
      fill(specText("Comentário Jira — override"), { nome: "Dev", ...rule }),
    );
    expect(
      M.commentOverrideRequested("Dev", {
        source: "document",
        document: { title: "politica-lgpd.pdf", version: 2 },
      }),
    ).toBe(
      fill(specText("Comentário Jira — override por documento"), {
        nome: "Dev",
        título: "politica-lgpd.pdf",
        n: "2",
      }),
    );
    expect(M.commentOverrideApproved("Ana", target, "exigência do cliente")).toBe(
      fill(specText("Comentário Jira — override aprovado"), {
        nome: "Ana",
        ...rule,
        justificativa: "exigência do cliente",
      }),
    );
    expect(M.commentOverrideDenied("Ana", target)).toBe(
      fill(specText("Comentário Jira — override negado"), { nome: "Ana", ...rule }),
    );
    expect(
      M.commentScopeChange({ body: "não precisa de e-mail", acs: ["AC-2"], explanation: "Remove o AC-2." }),
    ).toBe(
      fill(specText("Comentário Jira — escopo"), {
        texto: "não precisa de e-mail",
        ACs: "AC-2",
        explicação: "Remove o AC-2",
      }),
    );
  });

  it("histórico no get_issue", () => {
    expect(M.showHistory(2)).toBe(fill(specText("`get_issue` — histórico"), { n: "2" }));
    expect(M.showNone).toBe("Feedback: nenhum.");
    expect(M.showLine({ date: "14/12/2026", outcome: "accepted", body: "usar fila" })).toBe(
      fill(specText("`get_issue` — linha do feedback"), {
        data: "14/12/2026",
        resultado: "accepted",
        texto: "usar fila",
      }),
    );
  });
});
