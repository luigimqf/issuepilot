import { describe, expect, it } from "vitest";
import {
  ASSIGNED_INTAKE_JOB,
  ASSIGNED_INTAKE_JOB_OPTIONS,
  evaluateReadiness,
  INTAKE_COMMENTS,
  intakeCommentText,
  ISSUE_INTAKE_JOB,
  ISSUE_INTAKE_JOB_OPTIONS,
  ISSUE_STATES,
  mapTrackerIssueType,
  normalizeFieldLabel,
  OPT_IN_LABEL,
  planIntake,
  resolveKeptAssignee,
  type IntakeCurrent,
  type IssueState,
  type Readiness,
} from "../src/index.js";

const PASSED: Readiness = { result: "passed", missingFields: [] };
const MISSING: Readiness = { result: "missing_fields", missingFields: ["Critérios de aceite"] };
const NO_TEMPLATE: Readiness = { result: "no_template", missingFields: [] };

const current = (overrides: Partial<IntakeCurrent> = {}): IntakeCurrent => ({
  state: "needs_info",
  dorResult: "missing_fields",
  dorMissingFields: ["Critérios de aceite"],
  ...overrides,
});

describe("tipo do tracker → tipo de tarefa (P3)", () => {
  it.each([
    ["Story", "feature"],
    ["História", "feature"],
    ["historia", "feature"],
    ["Feature", "feature"],
    ["Funcionalidade", "feature"],
    ["Bug", "bug"],
    ["Defeito", "bug"],
    ["Task", "chore"],
    ["Tarefa", "chore"],
    ["  CHORE ", "chore"],
    ["Spike", "spike"],
  ])("%s → %s", (name, type) => {
    expect(mapTrackerIssueType(name)).toBe(type);
  });

  it.each(["Epic", "Subtarefa", "Sub-task", "Melhoria", ""])("%s fica de fora", (name) => {
    expect(mapTrackerIssueType(name)).toBeNull();
  });
});

describe("Definition of Ready", () => {
  it("label de opt-in", () => {
    expect(OPT_IN_LABEL).toBe("issue-pilot");
  });

  it("passa com todas as seções; falta com alguma; sem template não passa", () => {
    expect(evaluateReadiness({ hasTemplate: true, missingSections: [] })).toEqual(PASSED);
    expect(
      evaluateReadiness({ hasTemplate: true, missingSections: ["Critérios de aceite"] }),
    ).toEqual(MISSING);
    expect(evaluateReadiness({ hasTemplate: false, missingSections: [] })).toEqual(NO_TEMPLATE);
  });

  it("rótulo comparado sem espaços nas pontas, maiúsculas nem acentos (P11)", () => {
    expect(normalizeFieldLabel("  Critérios de Aceite ")).toBe("criterios de aceite");
    expect(normalizeFieldLabel("Criterios de aceite")).toBe(
      normalizeFieldLabel("CRITÉRIOS DE ACEITE"),
    );
    expect(normalizeFieldLabel("Regras de negócio")).toBe("regras de negocio");
  });

  it("textos dos comentários", () => {
    expect(INTAKE_COMMENTS.dorMissing(["Contexto", "Critérios de aceite"])).toBe(
      "Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: Contexto, Critérios de aceite.",
    );
    expect(INTAKE_COMMENTS.noTemplate("Spike")).toBe(
      "Não há template configurado para Spike. Fale com o PO responsável pelos templates.",
    );
    expect(INTAKE_COMMENTS.unsupportedType("Epic")).toBe(
      "O tipo Epic não é suportado pelo Issue-Pilot. Use Feature, Bug, Chore ou Spike.",
    );
    expect(intakeCommentText(MISSING, "feature")).toBe(
      INTAKE_COMMENTS.dorMissing(MISSING.missingFields),
    );
    expect(intakeCommentText(NO_TEMPLATE, "spike")).toBe(INTAKE_COMMENTS.noTemplate("Spike"));
    expect(intakeCommentText(PASSED, "feature")).toBeNull();
  });
});

describe("planIntake: tarefa fora da pipeline", () => {
  const base = { current: null, edited: true, alreadySkipped: false };

  it("sem a label: ignora", () => {
    expect(
      planIntake({ ...base, hasOptInLabel: false, typeMapped: true, readiness: PASSED }),
    ).toEqual({
      action: "ignore",
    });
    expect(
      planIntake({ ...base, hasOptInLabel: false, typeMapped: false, readiness: null }),
    ).toEqual({
      action: "ignore",
    });
  });

  it("com a label e tipo fora da tabela: não entra; comenta só na primeira vez", () => {
    expect(
      planIntake({ ...base, hasOptInLabel: true, typeMapped: false, readiness: null }),
    ).toEqual({
      action: "skip_unmapped",
      firstTime: true,
    });
    expect(
      planIntake({
        ...base,
        alreadySkipped: true,
        hasOptInLabel: true,
        typeMapped: false,
        readiness: null,
      }),
    ).toEqual({ action: "skip_unmapped", firstTime: false });
  });

  it("com a label e completa: entra em ready, sem comentário", () => {
    expect(
      planIntake({ ...base, hasOptInLabel: true, typeMapped: true, readiness: PASSED }),
    ).toEqual({
      action: "import",
      state: "ready",
      readiness: PASSED,
      comment: false,
    });
  });

  it.each([MISSING, NO_TEMPLATE])(
    "com a label e incompleta (%o): entra em needs_info, com comentário",
    (readiness) => {
      expect(planIntake({ ...base, hasOptInLabel: true, typeMapped: true, readiness })).toEqual({
        action: "import",
        state: "needs_info",
        readiness,
        comment: true,
      });
    },
  );
});

describe("planIntake: tarefa na pipeline", () => {
  const base = { hasOptInLabel: true, typeMapped: true, edited: true, alreadySkipped: false };

  it("needs_info → ready quando a DoR passa", () => {
    expect(planIntake({ ...base, current: current(), readiness: PASSED })).toEqual({
      action: "update",
      readiness: PASSED,
      transitionTo: "ready",
      recordValidation: true,
      comment: false,
    });
  });

  it("ready → needs_info quando deixa de cumprir a DoR (P1), com comentário", () => {
    const ready = current({ state: "ready", dorResult: "passed", dorMissingFields: [] });
    expect(planIntake({ ...base, current: ready, readiness: MISSING })).toEqual({
      action: "update",
      readiness: MISSING,
      transitionTo: "needs_info",
      recordValidation: true,
      comment: true,
    });
  });

  it("continua incompleta com a mesma lista: nada de novo (P9)", () => {
    expect(planIntake({ ...base, current: current(), readiness: MISSING })).toEqual({
      action: "update",
      readiness: MISSING,
      transitionTo: null,
      recordValidation: false,
      comment: false,
    });
    // A ordem dos campos não conta como mudança.
    const two = current({ dorMissingFields: ["Contexto", "Critérios de aceite"] });
    const swapped: Readiness = {
      result: "missing_fields",
      missingFields: ["Critérios de aceite", "Contexto"],
    };
    expect(planIntake({ ...base, current: two, readiness: swapped })).toMatchObject({
      recordValidation: false,
      comment: false,
    });
  });

  it("continua incompleta com outra lista: valida e comenta de novo (P9)", () => {
    const other: Readiness = { result: "missing_fields", missingFields: ["Contexto"] };
    expect(planIntake({ ...base, current: current(), readiness: other })).toEqual({
      action: "update",
      readiness: other,
      transitionTo: null,
      recordValidation: true,
      comment: true,
    });
  });

  it("sem template → faltam campos (o template foi criado): comenta com a lista", () => {
    const noTemplate = current({ dorResult: "no_template", dorMissingFields: [] });
    expect(planIntake({ ...base, current: noTemplate, readiness: MISSING })).toMatchObject({
      transitionTo: null,
      recordValidation: true,
      comment: true,
    });
  });

  it("ready que continua passando: nada muda", () => {
    const ready = current({ state: "ready", dorResult: "passed", dorMissingFields: [] });
    expect(planIntake({ ...base, current: ready, readiness: PASSED })).toEqual({
      action: "update",
      readiness: PASSED,
      transitionTo: null,
      recordValidation: false,
      comment: false,
    });
  });

  it("tarefa gravada antes da 010 (sem resultado): a primeira validação é registrada", () => {
    const legacy = current({ state: "ready", dorResult: null, dorMissingFields: [] });
    expect(planIntake({ ...base, current: legacy, readiness: PASSED })).toMatchObject({
      transitionTo: null,
      recordValidation: true,
      comment: false,
    });
  });

  it("needs_info por outro motivo (DoR já passava): só volta a ready se a tarefa foi editada", () => {
    // Mudança de escopo (feature 012): a DoR passa, e quem devolve a tarefa é a edição do PO, não o `list`.
    const scope = current({ dorResult: "passed", dorMissingFields: [] });
    expect(planIntake({ ...base, edited: false, current: scope, readiness: PASSED })).toMatchObject(
      {
        transitionTo: null,
        recordValidation: false,
      },
    );
    expect(planIntake({ ...base, edited: true, current: scope, readiness: PASSED })).toMatchObject({
      transitionTo: "ready",
      recordValidation: true,
    });
  });

  it.each(ISSUE_STATES.filter((state) => state !== "needs_info" && state !== "ready"))(
    "em %s: só o espelho muda, sem revalidar",
    (state) => {
      const later = current({
        state: state as IssueState,
        dorResult: "passed",
        dorMissingFields: [],
      });
      expect(planIntake({ ...base, current: later, readiness: MISSING })).toEqual({
        action: "update",
        readiness: null,
        transitionTo: null,
        recordValidation: false,
        comment: false,
      });
    },
  );

  it("sem a label (removida depois): continua na pipeline e é revalidada (P10)", () => {
    expect(
      planIntake({ ...base, hasOptInLabel: false, current: current(), readiness: PASSED }),
    ).toMatchObject({ action: "update", transitionTo: "ready" });
  });

  it("tipo trocado por um fora da tabela: quem chama valida com o tipo gravado", () => {
    expect(
      planIntake({ ...base, typeMapped: false, current: current(), readiness: PASSED }),
    ).toMatchObject({ action: "update", transitionTo: "ready" });
    // Sem resultado (não havia como validar): só o espelho.
    expect(
      planIntake({ ...base, typeMapped: false, current: current(), readiness: null }),
    ).toMatchObject({ action: "update", readiness: null, transitionTo: null });
  });
});

describe("jobs da entrada (ADR-0013)", () => {
  it("nomes e uma tentativa só (quem pediu está esperando)", () => {
    expect(ISSUE_INTAKE_JOB).toBe("issue.intake");
    expect(ASSIGNED_INTAKE_JOB).toBe("issues.intake.assigned");
    expect(ISSUE_INTAKE_JOB_OPTIONS.attempts).toBe(1);
    expect(ASSIGNED_INTAKE_JOB_OPTIONS.attempts).toBe(1);
  });
});

describe("responsável sem conta vinculada (feature 016, P11)", () => {
  const kept = { assigneeUserId: "ana", externalAssigneeId: "acc-ana" };
  it.each([
    ["conta vinculada a um usuário: é ele", kept, "acc-ana", "bia", "bia"],
    ["mesma conta, sem vínculo: continua quem estava", kept, "acc-ana", null, "ana"],
    ["outra conta, sem vínculo: ninguém", kept, "acc-bia", null, null],
    ["outra conta, vinculada: o dono dela", kept, "acc-bia", "bia", "bia"],
    ["sem responsável no tracker: ninguém", kept, null, null, null],
    ["tarefa nova sem vínculo: ninguém", null, "acc-ana", null, null],
    [
      "responsável gravado sem a conta da última leitura: ninguém",
      { assigneeUserId: "ana", externalAssigneeId: null },
      "acc-ana",
      null,
      null,
    ],
  ] as const)("%s", (_label, current, externalAssigneeId, linkedUserId, expected) => {
    expect(resolveKeptAssignee({ current, externalAssigneeId, linkedUserId })).toBe(expected);
  });
});
