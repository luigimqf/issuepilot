// Textos da listagem, da DoR e do status × a tabela "Textos da interface" da spec 010.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONFIG_HEALTH_MESSAGES,
  ISSUE_INTAKE_MESSAGES,
  ISSUE_STATES,
  issueNextStep,
  issueStatusLine,
} from "../src/index.js";

const SPEC = resolve(import.meta.dirname, "../../../specs/features/010-listagem-dor/spec.md");

/** Texto da linha da tabela cujo "Onde" é `where`. */
function specText(where: string): string {
  const text = readFileSync(SPEC, "utf8");
  const section = text.slice(text.indexOf("## Textos da interface"));
  const rows = section
    .slice(0, section.indexOf("## Decisões registradas"))
    .split(/\r?\n/)
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .filter((cells) => cells[1] === where);
  expect(rows.length, where).toBe(1);
  return rows[0]![2]!;
}

const fill = (template: string, values: Record<string, string>) =>
  Object.entries(values).reduce((text, [key, value]) => text.split(`{${key}}`).join(value), template);

const M = ISSUE_INTAKE_MESSAGES;

describe("textos × tabela da spec 010", () => {
  it("comentários no tracker", () => {
    expect(M.dorMissingComment(["Contexto", "Critérios de aceite"])).toBe(
      fill(specText("Comentário DoR"), { campos: "Contexto, Critérios de aceite" }),
    );
    expect(M.noTemplate("Spike")).toBe(fill(specText("Comentário sem template"), { tipo: "Spike" }));
    expect(M.unsupportedType("Epic")).toBe(
      fill(specText("Comentário tipo não suportado"), { tipo: "Epic" }),
    );
  });

  it("textos da lista", () => {
    expect(M.emptyList).toBe(specText("Lista vazia"));
    expect(M.invalidState("pronto")).toBe(
      fill(specText("Filtro inválido"), { valor: "pronto", estados: ISSUE_STATES.join(", ") }),
    );
    expect(M.invalidState("pronto")).toContain("needs_info, ready, spec_generating, ");
    expect(M.invalidType("epic")).toBe(fill(specText("Filtro de tipo inválido"), { valor: "epic" }));
    expect(M.notFound).toBe(specText("Não encontrada"));
    expect(M.accountNotLinked("https://app.exemplo.test")).toBe(
      fill(specText("Aviso da lista — sem conta vinculada"), { APP_URL: "https://app.exemplo.test" }),
    );
    expect(M.trackerUnavailable).toBe(
      specText("Aviso da lista — Jira fora do ar ou prazo estourado"),
    );
  });

  it("avisos do status", () => {
    expect(M.syncPending).toBe(specText("Sincronização pendente (spec 009)"));
    expect(M.editedAfterSpec(1)).toBe(fill(specText("Alterada após spec"), { n: "1" }));
    // Texto da spec 008, mostrado também pelo `/issue-pilot:status` quando há pendência bloqueante.
    expect(CONFIG_HEALTH_MESSAGES.blocking).toBe(specText("Pendência bloqueante (spec 008)"));
  });

  const issue = { key: "PAG-42", type: "feature" as const, dorResult: "passed" as const, dorMissingFields: [] };

  it.each([
    "ready",
    "spec_generating",
    "spec_review",
    "spec_approved",
    "implementing",
    "quality_check",
    "impl_review",
    "done",
    "escalated",
  ] as const)("próximo passo — %s", (state) => {
    expect(issueNextStep({ ...issue, state })).toBe(
      fill(specText(`Próximo passo — ${state}`), { key: "PAG-42" }),
    );
  });

  it("próximo passo — needs_info com campos faltando, sem template e sem detalhe", () => {
    expect(
      issueNextStep({
        ...issue,
        state: "needs_info",
        dorResult: "missing_fields",
        dorMissingFields: ["Critérios de aceite"],
      }),
    ).toBe(fill(specText("Próximo passo — needs_info"), { campos: "Critérios de aceite" }));
    expect(
      issueNextStep({ ...issue, type: "spike", state: "needs_info", dorResult: "no_template" }),
    ).toBe(fill(specText("Próximo passo — needs_info sem template"), { tipo: "Spike" }));
    // Em `needs_info` por outro motivo (mudança de escopo, feature 012): sem a lista de campos.
    expect(issueNextStep({ ...issue, state: "needs_info", dorResult: "passed" })).toBe(
      "Aguarde o PO completar a tarefa no Jira.",
    );
  });

  it("próximo passo com PR: com o endereço e, antes da 014, sem ele", () => {
    const url = "https://github.com/acme/payments/pull/7";
    expect(issueNextStep({ ...issue, state: "pr_draft" }, { pullRequestUrl: url })).toBe(
      fill(specText("Próximo passo — pr_draft"), { url, key: "PAG-42" }),
    );
    expect(issueNextStep({ ...issue, state: "in_code_review" }, { pullRequestUrl: url })).toBe(
      fill(specText("Próximo passo — in_code_review"), { url }),
    );
    expect(issueNextStep({ ...issue, state: "pr_draft" })).toBe(
      "Confira o PR e rode /issue-pilot:approve --id PAG-42.",
    );
    expect(issueNextStep({ ...issue, state: "in_code_review" })).toBe("Aguarde a revisão do PR.");
  });

  it("linha do status: checkpoint só nos estados de checkpoint", () => {
    const next = issueNextStep({ ...issue, state: "spec_review" });
    expect(issueStatusLine("spec_review", next)).toBe(
      'Estado: spec_review (checkpoint 1). Próximo passo: Revise a spec e rode /issue-pilot:approve --id PAG-42 ou /issue-pilot:feedback --id PAG-42 "...".',
    );
    expect(issueStatusLine("impl_review", "x.")).toBe("Estado: impl_review (checkpoint 2). Próximo passo: x.");
    expect(issueStatusLine("pr_draft", "x.")).toBe("Estado: pr_draft (checkpoint 3). Próximo passo: x.");
    expect(issueStatusLine("ready", "x.")).toBe("Estado: ready. Próximo passo: x.");
  });
});
