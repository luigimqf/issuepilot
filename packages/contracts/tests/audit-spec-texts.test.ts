// Rótulos e textos da auditoria × as tabelas "Textos da interface" da spec 015.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUDIT_EVENT_LABELS,
  AUDIT_EVENT_TYPES,
  AUDIT_MESSAGES,
  auditActorLabel,
  auditEventLabel,
  FIRST_STEP_LABELS,
  FIRST_STEPS_MESSAGES,
} from "../src/index.js";

const SPEC = readFileSync(
  resolve(import.meta.dirname, "../../../specs/features/015-console-auditoria/spec.md"),
  "utf8",
);
const section = SPEC.slice(
  SPEC.indexOf("## Textos da interface"),
  SPEC.indexOf("## Decisões registradas"),
);
const rows = section
  .split(/\r?\n/)
  .map((line) => line.split("|").map((cell) => cell.trim()))
  .filter((cells) => cells.length > 3);

/** Texto da linha cujo "Onde" é `where`. */
function specText(where: string): string {
  const found = rows.filter((cells) => cells[1] === where);
  expect(found.length, where).toBe(1);
  return found[0]![2]!;
}

describe("textos × tabelas da spec 015", () => {
  const M = AUDIT_MESSAGES;

  it("todo tipo do catálogo tem o rótulo da tabela, e a tabela não tem tipo a mais", () => {
    const table = rows.filter((cells) => /^`[a-z_]+\.[a-z_]+`$/.test(cells[1]!));
    expect(table.map((cells) => cells[1]!.slice(1, -1))).toEqual([...AUDIT_EVENT_TYPES]);
    for (const cells of table)
      expect(AUDIT_EVENT_LABELS[cells[1]!.slice(1, -1) as keyof typeof AUDIT_EVENT_LABELS]).toBe(
        cells[2],
      );
  });

  it("tipo fora do catálogo aparece com o próprio código", () => {
    expect(auditEventLabel("override.decided")).toBe("Override decidido");
    expect(auditEventLabel("legacy.something")).toBe("legacy.something");
  });

  it("título, filtros, colunas e vazio", () => {
    expect(M.title).toBe(specText("Título"));
    expect(Object.values(M.filters).join(" · ")).toBe(specText("Filtros"));
    expect(Object.values(M.columns).join(" · ")).toBe(specText("Colunas"));
    expect(M.empty).toBe(specText("Vazio"));
    expect(M.noValue).toBe(specText("Célula sem valor"));
    expect(M.loadFailed).toBe(specText("Falha ao carregar"));
  });

  it("atores", () => {
    const fill = (template: string, values: Record<string, string>) =>
      Object.entries(values).reduce((text, [k, v]) => text.split(`{${k}}`).join(v), template);
    const base = { actorId: null, actorName: null, onBehalfOf: null, payload: {} };
    expect(
      auditActorLabel({ ...base, actorType: "user", actorId: "u1", actorName: "Ana Souza" }),
    ).toBe("Ana Souza");
    expect(
      auditActorLabel({
        ...base,
        actorType: "agent",
        actorId: "acceptance-verifier",
        onBehalfOf: { id: "u1", name: "Davi Lima" },
      }),
    ).toBe(fill(specText("Ator agente"), { nome: "acceptance-verifier", pessoa: "Davi Lima" }));
    expect(auditActorLabel({ ...base, actorType: "system", actorId: "worker:issue.sync" })).toBe(
      specText("Ator sistema"),
    );
    expect(auditActorLabel({ ...base, actorType: "system" })).toBe(specText("Ator sistema"));
    expect(auditActorLabel({ ...base, actorType: "webhook", actorId: "github" })).toBe(
      specText("Ator webhook do GitHub"),
    );
    expect(auditActorLabel({ ...base, actorType: "webhook", actorId: "jira" })).toBe(
      specText("Ator webhook do Jira"),
    );
    expect(
      auditActorLabel({
        ...base,
        actorType: "webhook",
        actorId: "github",
        payload: { reviewerLogin: "rita" },
      }),
    ).toBe(fill(specText("Ator revisor"), { login: "rita" }));
  });

  it("passo do Auditor nos primeiros passos", () => {
    expect(FIRST_STEP_LABELS.review_audit).toBe(specText("Primeiros passos — passo do Auditor"));
    expect(FIRST_STEPS_MESSAGES.descriptions.review_audit).toBe(
      specText("Primeiros passos — descrição do passo"),
    );
  });
});
