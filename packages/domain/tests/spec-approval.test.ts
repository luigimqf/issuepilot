import { describe, expect, it } from "vitest";
import {
  CONFLICTS_QUEUE,
  decidePlanApproval,
  hasDedicatedRoute,
  ISSUE_CONTEXT_JOB,
  ISSUE_STATES,
  invalidTransitionMessage,
  isSpecWaitJobExpired,
  RULE_CONFLICT_JOB,
  ruleConflictVerdict,
  SPEC_GENERATION_SOURCES,
  SPEC_WAIT_JOB_OPTIONS,
  SPEC_WAIT_JOBS,
  SPEC_WRONG_STATE_MESSAGE,
} from "../src/index.js";

describe("checkpoint 1 (aprovação do plano)", () => {
  it("aprova a versão atual em spec_review", () => {
    expect(decidePlanApproval({ state: "spec_review", currentVersion: 2, specVersion: 2 })).toEqual(
      { ok: true },
    );
  });

  it("versão diferente da atual é desatualizada, com a versão atual", () => {
    expect(decidePlanApproval({ state: "spec_review", currentVersion: 3, specVersion: 2 })).toEqual(
      {
        ok: false,
        error: "stale",
        currentVersion: 3,
      },
    );
    // Versão que ainda não existe também não é a atual.
    expect(
      decidePlanApproval({ state: "spec_review", currentVersion: 2, specVersion: 5 }),
    ).toMatchObject({
      error: "stale",
      currentVersion: 2,
    });
  });

  it.each(ISSUE_STATES.filter((state) => state !== "spec_review"))(
    "fora de spec_review (%s) não aprova",
    (state) => {
      expect(decidePlanApproval({ state, currentVersion: 1, specVersion: 1 })).toEqual({
        ok: false,
        error: "invalid_state",
      });
    },
  );

  it("tarefa sem spec não tem o que aprovar", () => {
    expect(
      decidePlanApproval({ state: "spec_review", currentVersion: null, specVersion: 1 }),
    ).toEqual({
      ok: false,
      error: "invalid_state",
    });
  });
});

describe("transições da spec", () => {
  it("a spec é gerada a partir de ready, spec_review e escalated", () => {
    expect([...SPEC_GENERATION_SOURCES]).toEqual(["ready", "spec_review", "escalated"]);
  });

  it.each(ISSUE_STATES.filter((state) => !["ready", "spec_review", "escalated"].includes(state)))(
    "de %s para spec_generating, o texto é o da spec 011",
    (state) => {
      expect(invalidTransitionMessage(state, "spec_generating")).toBe(
        "A spec só pode ser gerada nos estados ready, spec_review ou escalated.",
      );
      expect(SPEC_WRONG_STATE_MESSAGE).toBe(invalidTransitionMessage(state, "spec_generating"));
    },
  );

  it("as outras transições inválidas continuam com o texto da 009", () => {
    expect(invalidTransitionMessage("ready", "spec_approved")).toBe(
      "Não é possível passar de ready para spec_approved.",
    );
  });

  it("duas transições só acontecem pelas rotas próprias", () => {
    expect(hasDedicatedRoute("spec_generating", "spec_review")).toBe(true);
    expect(hasDedicatedRoute("spec_review", "spec_approved")).toBe(true);
    expect(hasDedicatedRoute("spec_review", "spec_generating")).toBe(false);
    expect(hasDedicatedRoute("ready", "spec_generating")).toBe(false);
  });
});

describe("jobs da spec (ADR-0014)", () => {
  it("nomes, fila própria do julgamento e opções de quem espera", () => {
    expect(CONFLICTS_QUEUE).toBe("conflicts");
    expect(RULE_CONFLICT_JOB).toBe("rule_conflict.check");
    expect(ISSUE_CONTEXT_JOB).toBe("issue.context");
    // Uma tentativa (o dev está esperando); a idade é só a reserva da limpeza feita pela API e pelo worker.
    expect(SPEC_WAIT_JOBS).toEqual([ISSUE_CONTEXT_JOB, RULE_CONFLICT_JOB]);
    expect(SPEC_WAIT_JOB_OPTIONS).toEqual({
      attempts: 1,
      removeOnComplete: { age: 60 },
      removeOnFail: { age: 60 },
    });
  });

  it("prazo de quem espera: só vence depois do instante marcado; sem prazo (ou fora do formato), nunca", () => {
    expect(isSpecWaitJobExpired({ expiresAt: 1000 }, 1000)).toBe(false);
    expect(isSpecWaitJobExpired({ expiresAt: 1000 }, 1001)).toBe(true);
    expect(isSpecWaitJobExpired({}, Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(isSpecWaitJobExpired({ expiresAt: "1000" }, 2000)).toBe(false);
  });

  it("veredito: blocker é conflito, só warning é aviso, info não conta", () => {
    const c = (severity: "blocker" | "warning" | "info") => ({ severity });
    expect(ruleConflictVerdict([])).toBe("ok");
    expect(ruleConflictVerdict([c("info")])).toBe("ok");
    expect(ruleConflictVerdict([c("warning"), c("info")])).toBe("warning");
    expect(ruleConflictVerdict([c("warning"), c("blocker")])).toBe("conflict");
  });
});
