import { describe, expect, it } from "vitest";
import {
  SPEC_SECTION_TITLES,
  SPEC_VALIDATION_MESSAGES as M,
  validateSpecVersion,
  type ExistingPlanTask,
  type SpecVersionDraft,
} from "../src/index.js";

const sections = (titles: readonly string[] = SPEC_SECTION_TITLES) =>
  ["# Spec — PAG-42", ...titles.map((title) => `## ${title}\n\nTexto de ${title}.`)].join("\n\n");

const draft = (overrides: Partial<SpecVersionDraft> = {}): SpecVersionDraft => ({
  contentMd: sections(),
  acceptanceCriteria: [
    { code: "AC-1", text: "Gera o QR Code." },
    { code: "AC-2", text: "Libera o pedido." },
  ],
  planTasks: [
    {
      code: "T-1",
      action: "add",
      description: "Rota do QR Code",
      coversAcceptanceCriteria: ["AC-1"],
      expectedTests: "aceite AC-1",
    },
    {
      code: "T-2",
      action: "add",
      description: "Liberação",
      coversAcceptanceCriteria: ["AC-2"],
      expectedTests: "teste",
    },
  ],
  ...overrides,
});

const existing = (
  overrides: Array<Partial<ExistingPlanTask> & { code: string }>,
): ExistingPlanTask[] =>
  overrides.map((task) => ({
    description: `Tarefa ${task.code}`,
    coversAcceptanceCriteria: ["AC-1"],
    expectedTests: null,
    status: "pending",
    ...task,
  }));

const messages = (result: ReturnType<typeof validateSpecVersion>) =>
  result.ok ? [] : result.errors.map((error) => error.message);

describe("validateSpecVersion — primeira versão", () => {
  it("v1 válida devolve o plano, com as tarefas novas pendentes", () => {
    const result = validateSpecVersion(draft(), []);
    expect(result).toEqual({
      ok: true,
      plan: {
        added: ["T-1", "T-2"],
        invalidated: [],
        tasks: [
          {
            code: "T-1",
            description: "Rota do QR Code",
            coversAcceptanceCriteria: ["AC-1"],
            expectedTests: "aceite AC-1",
            status: "pending",
          },
          {
            code: "T-2",
            description: "Liberação",
            coversAcceptanceCriteria: ["AC-2"],
            expectedTests: "teste",
            status: "pending",
          },
        ],
      },
    });
  });

  it("as cinco seções são obrigatórias, na ordem do texto do erro", () => {
    const result = validateSpecVersion(
      draft({ contentMd: sections(["Contexto", "Design técnico"]) }),
      [],
    );
    expect(messages(result)).toEqual([
      M.missingSections(["Regras aplicáveis", "Plano", "Histórico"]),
    ]);
    expect(M.missingSections(["Plano", "Histórico"])).toBe(
      "Faltam seções na spec: Plano, Histórico.",
    );
  });

  it("o título da seção vale em qualquer nível, sem maiúsculas nem acentos; em bloco de código não vale", () => {
    const loose =
      "# CONTEXTO\n\n### regras aplicaveis\n\n## Design tecnico\n\n## Plano\n\n## Historico\n";
    expect(validateSpecVersion(draft({ contentMd: loose }), []).ok).toBe(true);
    const fenced =
      sections(["Contexto", "Regras aplicáveis", "Design técnico", "Plano"]) +
      "\n\n```md\n## Histórico\n```\n";
    expect(messages(validateSpecVersion(draft({ contentMd: fenced }), []))).toEqual([
      M.missingSections(["Histórico"]),
    ]);
  });

  it("critério sem tarefa", () => {
    const result = validateSpecVersion(
      draft({
        planTasks: [
          {
            code: "T-1",
            action: "add",
            description: "x",
            coversAcceptanceCriteria: ["AC-1"],
            expectedTests: "teste",
          },
        ],
      }),
      [],
    );
    expect(messages(result)).toEqual(["O AC-2 não é coberto por nenhuma tarefa do plano."]);
    expect(result.ok ? null : result.errors[0]!.field).toBe("acceptanceCriteria");
  });

  it("tarefa citando critério que não existe", () => {
    const result = validateSpecVersion(
      draft({
        planTasks: [
          {
            code: "T-1",
            action: "add",
            description: "x",
            coversAcceptanceCriteria: ["AC-1", "AC-2"],
            expectedTests: "teste",
          },
          {
            code: "T-2",
            action: "add",
            description: "y",
            coversAcceptanceCriteria: ["AC-9"],
            expectedTests: "teste",
          },
        ],
      }),
      [],
    );
    expect(messages(result)).toEqual(["A tarefa T-2 cita um critério que não existe: AC-9."]);
  });

  it("critério e tarefa repetidos; tarefa nova sem descrição, sem critério ou sem testes esperados", () => {
    const result = validateSpecVersion(
      draft({
        acceptanceCriteria: [
          { code: "AC-1", text: "a" },
          { code: "AC-1", text: "b" },
        ],
        planTasks: [
          {
            code: "T-1",
            action: "add",
            description: "x",
            coversAcceptanceCriteria: ["AC-1"],
            expectedTests: "teste",
          },
          {
            code: "T-1",
            action: "add",
            description: "y",
            coversAcceptanceCriteria: ["AC-1"],
            expectedTests: "teste",
          },
          {
            code: "T-2",
            action: "add",
            coversAcceptanceCriteria: ["AC-1"],
            expectedTests: "teste",
          },
          {
            code: "T-3",
            action: "add",
            description: "z",
            coversAcceptanceCriteria: [],
            expectedTests: "teste",
          },
          { code: "T-4", action: "add", description: "w", coversAcceptanceCriteria: ["AC-1"] },
          {
            code: "T-5",
            action: "add",
            description: "v",
            coversAcceptanceCriteria: ["AC-1"],
            expectedTests: "  ",
          },
        ],
      }),
      [],
    );
    expect(messages(result)).toEqual([
      M.duplicateCriterion("AC-1"),
      M.duplicateTask("T-1"),
      M.addIncomplete("T-2"),
      M.addIncomplete("T-3"),
      M.addIncomplete("T-4"),
      M.addIncomplete("T-5"),
    ]);
    expect(M.addIncomplete("T-4")).toBe(
      "A tarefa nova T-4 precisa de descrição, de ao menos um critério de aceite e dos testes esperados.",
    );
  });

  it("invalidar ou manter tarefa que não existe", () => {
    const result = validateSpecVersion(
      draft({
        planTasks: [
          {
            code: "T-1",
            action: "add",
            description: "x",
            coversAcceptanceCriteria: ["AC-1", "AC-2"],
            expectedTests: "teste",
          },
          { code: "T-7", action: "invalidate" },
          { code: "T-8", action: "keep" },
        ],
      }),
      [],
    );
    expect(messages(result)).toEqual([M.unknownTask("T-7"), M.unknownTask("T-8")]);
  });
});

describe("validateSpecVersion — versão sobre versão (delta)", () => {
  const v1 = existing([
    { code: "T-1", coversAcceptanceCriteria: ["AC-1"] },
    { code: "T-2", coversAcceptanceCriteria: ["AC-2"], status: "done" },
    { code: "T-3", coversAcceptanceCriteria: ["AC-2"], status: "invalidated" },
  ]);

  it("nova, invalidada e mantida; tarefa ausente da lista é mantida; `done` pode ser invalidada", () => {
    const result = validateSpecVersion(
      draft({
        planTasks: [
          { code: "T-2", action: "invalidate" },
          {
            code: "T-4",
            action: "add",
            description: "Refazer",
            coversAcceptanceCriteria: ["AC-2"],
            expectedTests: "teste",
          },
        ],
      }),
      v1,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.added).toEqual(["T-4"]);
    expect(result.plan.invalidated).toEqual(["T-2"]);
    expect(result.plan.tasks.map((task) => [task.code, task.status])).toEqual([
      ["T-1", "pending"],
      ["T-2", "invalidated"],
      ["T-3", "invalidated"],
      ["T-4", "pending"],
    ]);
  });

  it("código já usado não volta, nem o de tarefa invalidada", () => {
    for (const code of ["T-1", "T-3"]) {
      const result = validateSpecVersion(
        draft({
          planTasks: [
            {
              code,
              action: "add",
              description: "De novo",
              coversAcceptanceCriteria: ["AC-2"],
              expectedTests: "teste",
            },
          ],
        }),
        v1,
      );
      expect(messages(result)).toContain(`O código ${code} já foi usado nesta spec.`);
    }
  });

  it("tarefa já invalidada não é invalidada nem mantida de novo", () => {
    const result = validateSpecVersion(
      draft({
        planTasks: [
          { code: "T-3", action: "invalidate" },
          { code: "T-3", action: "keep" },
        ],
      }),
      v1,
    );
    expect(messages(result)).toEqual([M.alreadyInvalidated("T-3"), M.duplicateTask("T-3")]);
  });

  it("invalidar a única tarefa de um critério deixa o critério descoberto", () => {
    const result = validateSpecVersion(
      draft({ planTasks: [{ code: "T-1", action: "invalidate" }] }),
      v1,
    );
    expect(messages(result)).toEqual(["O AC-1 não é coberto por nenhuma tarefa do plano."]);
  });

  it("tarefa mantida que cita critério removido da spec", () => {
    const result = validateSpecVersion(
      draft({
        acceptanceCriteria: [{ code: "AC-2", text: "Libera o pedido." }],
        planTasks: [],
      }),
      v1,
    );
    expect(messages(result)).toEqual(["A tarefa T-1 cita um critério que não existe: AC-1."]);
  });

  it("a ordem do plano é a dos números, não a do texto (T-10 depois de T-9)", () => {
    const many = existing(
      Array.from({ length: 9 }, (_, index) => ({
        code: `T-${index + 1}`,
        coversAcceptanceCriteria: ["AC-1", "AC-2"],
      })),
    );
    const result = validateSpecVersion(
      draft({
        planTasks: [
          {
            code: "T-10",
            action: "add",
            description: "x",
            coversAcceptanceCriteria: ["AC-1"],
            expectedTests: "teste",
          },
        ],
      }),
      many,
    );
    expect(result.ok && result.plan.tasks.at(-1)!.code).toBe("T-10");
  });
});
