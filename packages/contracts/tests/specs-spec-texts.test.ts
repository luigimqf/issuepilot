// Textos da spec, do checkpoint 1 e da checagem de conflito × a tabela "Textos da interface" da spec 011.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SPEC_MESSAGES } from "../src/index.js";

const SPEC = resolve(import.meta.dirname, "../../../specs/features/011-spec-checkpoint1/spec.md");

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

const M = SPEC_MESSAGES;

describe("textos × tabela da spec 011", () => {
  it("geração e aprovação", () => {
    expect(M.specReady(1, "PAG-42")).toBe(fill(specText("Spec pronta"), { n: "1", key: "PAG-42" }));
    expect(M.wrongState).toBe(specText("Estado errado"));
    expect(M.localDiverged(1)).toBe(fill(specText("Divergência local"), { n: "1" }));
    expect(M.planApproved(2, "PAG-42")).toBe(
      fill(specText("Plano aprovado"), { n: "2", key: "PAG-42" }),
    );
    expect(M.staleOnApprove(3)).toBe(fill(specText("Versão desatualizada"), { n: "3" }));
    expect(M.staleOnSave(3)).toBe(fill(specText("Versão base atrasada"), { n: "3" }));
  });

  it("conflito com regra", () => {
    const values = { título: "Nunca registrar dados pessoais em logs", n: "3", explicação: "Loga o CPF." };
    expect(M.ruleConflictLine(values.título, 3, values.explicação)).toBe(
      fill(specText("Spec em conflito com regra"), values),
    );
    expect(M.ruleConflictClosing).toBe(specText("Fecho do conflito"));
    expect(M.ruleWarningLine(values.título, 3, values.explicação)).toBe(
      fill(specText("Checagem — regra de aviso"), values),
    );
    expect(M.noConflict).toBe(specText("Checagem sem conflito"));
    expect(
      M.ruleConflict([
        { ruleTitle: "Regra A", ruleVersion: 1, explanation: "Motivo A." },
        { ruleTitle: "Regra B", ruleVersion: 2, explanation: "Motivo B." },
      ]),
    ).toBe(
      [
        'A spec fere a regra "Regra A" (v1): Motivo A.',
        'A spec fere a regra "Regra B" (v2): Motivo B.',
        "Corrija a parte em conflito e salve de novo.",
      ].join("\n"),
    );
  });

  it("recusas de conteúdo e de repositório", () => {
    expect(M.repositoryOfAnotherProject("PAG-42")).toBe(
      fill(specText("Repositório de outro projeto"), { key: "PAG-42" }),
    );
    expect(M.missingSections(["Plano", "Histórico"])).toBe(
      fill(specText("Seções faltando"), { lista: "Plano, Histórico" }),
    );
    expect(M.uncoveredCriterion("AC-3")).toBe(fill(specText("AC sem tarefa"), { "AC-n": "AC-3" }));
    expect(M.unknownCriterion("T-2", "AC-9")).toBe(
      fill(specText("Tarefa cita AC inexistente"), { "T-n": "T-2", "AC-n": "AC-9" }),
    );
    expect(M.taskCodeReused("T-3")).toBe(fill(specText("Código reaproveitado"), { "T-n": "T-3" }));
    expect(M.duplicateCriterion("AC-1")).toBe(
      fill(specText("Critério repetido"), { "AC-n": "AC-1" }),
    );
    expect(M.duplicateTask("T-1")).toBe(fill(specText("Tarefa repetida"), { "T-n": "T-1" }));
    expect(M.addIncomplete("T-2")).toBe(
      fill(specText("Tarefa nova incompleta"), { "T-n": "T-2" }),
    );
    expect(M.unknownTask("T-7")).toBe(fill(specText("Tarefa inexistente"), { "T-n": "T-7" }));
    expect(M.alreadyInvalidated("T-3")).toBe(
      fill(specText("Tarefa já invalidada"), { "T-n": "T-3" }),
    );
    expect(M.unknownSources).toBe(specText("Fonte inexistente"));
    expect(M.specTooLong).toBe(specText("Spec grande demais"));
  });

  it("CLI: pasta fora de repositório Git e commit do CLAUDE.md desconhecido", () => {
    expect(M.notGitRepository).toBe(specText("Pasta fora de repositório Git"));
    expect(M.claudeMdCommitUnknown).toBe(specText("Commit do CLAUDE.md desconhecido"));
    expect(M.localOutsideRepository("PAG-42")).toBe(
      fill(specText("Pasta da spec fora do repositório"), { key: "PAG-42" }),
    );
  });

  it("indisponibilidade", () => {
    expect(M.trackerUnavailable).toBe(specText("Jira indisponível no contexto"));
    expect(M.conflictCheckUnavailable).toBe(specText("Validação indisponível"));
    expect(M.conflictCheckRateLimited).toBe(specText("Limite de validações"));
  });

  it("show, spec local ausente e restauração", () => {
    expect(M.showApproved(2)).toBe(fill(specText("`show` — spec aprovada"), { n: "2" }));
    expect(M.showPending(2)).toBe(fill(specText("`show` — spec aguardando"), { n: "2" }));
    expect(M.showTask({ code: "T-1", status: "pending", description: "Criar a rota", acs: ["AC-1", "AC-2"] })).toBe(
      fill(specText("`show` — tarefa do plano"), {
        "T-n": "T-1",
        status: "pending",
        descrição: "Criar a rota",
        ACs: "AC-1, AC-2",
      }),
    );
    expect(M.localMissing("PAG-42")).toBe(fill(specText("Spec local ausente"), { key: "PAG-42" }));
    expect(M.restored(2, "PAG-42")).toBe(fill(specText("Spec restaurada"), { n: "2", key: "PAG-42" }));
  });
});
