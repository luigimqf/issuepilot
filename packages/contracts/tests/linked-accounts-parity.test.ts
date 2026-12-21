// Paridade Zod ↔ OpenAPI e textos × tabelas da spec 016 (contas vinculadas e primeiros passos).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { expectParity, ok, type ParityPair } from "./parity.js";

const pairs: ParityPair[] = [
  ["#/components/schemas/LinkedAccountProvider", contracts.linkedAccountProviderSchema, "output"],
  ["#/components/schemas/LinkedAccount", contracts.linkedAccountSchema, "output"],
  ["#/components/schemas/AccountLinkStart", contracts.accountLinkStartSchema, "output"],
  ["#/components/schemas/FirstStepId", contracts.firstStepIdSchema, "output"],
  ["#/components/schemas/FirstStep", contracts.firstStepSchema, "output"],
  ["#/components/schemas/FirstSteps", contracts.firstStepsSchema, "output"],
  [ok("/me/linked-accounts", "get"), contracts.linkedAccountListSchema, "output"],
  [ok("/me/linked-accounts/{provider}/link", "post"), contracts.accountLinkStartSchema, "output"],
  [ok("/me/first-steps", "get"), contracts.firstStepsSchema, "output"],
  [ok("/me/first-steps/{step}/acknowledge", "post"), contracts.firstStepsSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (feature 016)", () => {
  it.each(pairs)("%s", expectParity);
});

const SPEC = readFileSync(
  resolve(import.meta.dirname, "../../../specs/features/016-conta-jira-primeiros-passos/spec.md"),
  "utf8",
);

const rowsOf = (from: string, to: string) =>
  SPEC.slice(SPEC.indexOf(from), SPEC.indexOf(to))
    .split(/\r?\n/)
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .filter((cells) => cells.length > 3);

/** Texto da linha da tabela "Textos da interface" cujo "Onde" é `where`. */
function specText(where: string): string {
  const rows = rowsOf("## Textos da interface", "## Decisões registradas").filter(
    (cells) => cells[1] === where || cells[1]?.startsWith(`${where} (`),
  );
  expect(rows.length, where).toBe(1);
  return rows[0]![2]!;
}

describe("textos × tabelas da spec 016", () => {
  const M = contracts.LINKED_ACCOUNT_MESSAGES;

  it("contas vinculadas", () => {
    expect(M.notLinked).toBe(specText("Sem conta"));
    expect(M.link).toBe(specText("Botão principal"));
    expect(M.linkedTo("Ana Souza")).toBe(
      specText("Com conta").split("{nome no Jira}").join("Ana Souza"),
    );
    expect(`${M.replace} · ${M.unlink}`).toBe(specText("Ações"));
    expect(M.results.vinculada).toBe(specText("Sucesso"));
    expect(M.unlinked).toBe(specText("Desvinculada"));
    expect(M.results.outro_site).toBe(specText("Conta de outro site"));
    expect(M.results.em_uso).toBe(specText("Conta em uso"));
    expect(M.results.cancelado).toBe(specText("Cancelado"));
    expect(M.results.erro).toBe(specText("Outras falhas do vínculo"));
    expect(M.lead).toBe(specText("Abertura de Minha conta"));
    expect(M.linkHelp).toBe(specText("Ajuda do botão principal"));
    expect(M.linkedWithoutName).toBe(specText("Com conta, sem o nome"));
    expect(M.confirmUnlinkTitle).toBe(specText("Confirmação do desvínculo, título"));
    expect(M.confirmUnlinkText).toBe(specText("Confirmação do desvínculo, texto"));
    expect(M.unlinkFailed).toBe(specText("Falha ao desvincular"));
    expect(M.loadFailed).toBe(specText("Falha ao carregar Minha conta"));
    expect(M.trackerNotConnected).toBe(specText("Jira não conectado"));
    expect(Object.keys(M.results).sort()).toEqual([...contracts.ACCOUNT_LINK_RESULTS].sort());
  });

  it("aviso do CLI igual ao da spec 010", () => {
    expect(contracts.ISSUE_INTAKE_MESSAGES.accountNotLinked("{APP_URL}")).toBe(
      specText("Aviso do CLI"),
    );
  });

  it("primeiros passos", () => {
    const F = contracts.FIRST_STEPS_MESSAGES;
    expect(F.title).toBe(specText("Título dos primeiros passos"));
    expect(F.dismiss).toBe(specText("Dispensar"));
    expect(F.allDone).toBe(specText("Tudo feito"));
    expect(`${F.done} · ${F.pending}`).toBe(specText("Estado do passo"));
    expect(F.acknowledge).toBe(specText("Marcar passo informativo"));
    expect(F.acknowledgeFailed).toBe(specText("Falha ao marcar passo"));
    expect(F.dismissFailed).toBe(specText("Falha ao dispensar"));
    // O passo do Auditor é da feature 015: o texto dele é conferido contra a spec 015 (audit-spec-texts).
    const steps016 = contracts.FIRST_STEP_IDS.filter((id) => id !== "review_audit");
    const where = ["conta do Jira", "plugin", "repositório", "regras", "templates", "aprovações"];
    expect(steps016.map((id) => F.descriptions[id])).toEqual(
      where.map((name) => specText(`Passo — ${name}`)),
    );
    const labels = rowsOf("### Passos e de onde vem cada um", "Os passos saem das permissões")
      .map((cells) => cells[1]!)
      .filter((cell) => cell !== "Passo" && !/^-+$/.test(cell));
    expect(
      steps016.map((id) => contracts.FIRST_STEP_LABELS[id]),
    ).toEqual(labels.map((label) => label.replaceAll("`", "")));
  });
});
