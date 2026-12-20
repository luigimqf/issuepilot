import { describe, expect, it } from "vitest";
import {
  decideTransition,
  hasDedicatedRoute,
  IMPLEMENTATION_WRONG_STATE_MESSAGE,
  invalidTransitionMessage,
  ISSUE_STATES,
  SPEC_GENERATING_TIMEOUT_MS,
  timeoutTarget,
  TRANSITIONS,
  type IssueState,
  type TransitionActor,
} from "../src/index.js";

const USER: TransitionActor = { type: "user" };
const SYSTEM: TransitionActor = { type: "system" };
const WEBHOOK: TransitionActor = { type: "webhook" };
const SCOPE_APPROVER: TransitionActor = { type: "scope_approver" };
const agent = (name: string): TransitionActor => ({ type: "agent", agent: name });

/** As 31 transições do glossário (specs/glossario.md › Estados e ciclos de vida) e quem pode cada uma. */
const GLOSSARY: Array<[IssueState, IssueState, string[]]> = [
  // Feature 012: quem decide a mudança de escopo no console (PO, ou Tech Lead se o tenant permitir).
  ["needs_info", "ready", ["system", "scope_approver"]],
  // Mudança de escopo recusada: a tarefa volta ao checkpoint de onde veio o feedback (2026-12-17).
  ["needs_info", "spec_review", ["scope_approver"]],
  ["needs_info", "impl_review", ["scope_approver"]],
  // Feature 010: a tarefa editada no Jira deixa de cumprir a Definition of Ready.
  ["ready", "needs_info", ["system"]],
  ["ready", "spec_generating", ["user"]],
  ["spec_generating", "spec_review", ["agent:spec-writer", "system"]],
  ["spec_generating", "ready", ["system"]],
  ["spec_generating", "escalated", ["system"]],
  ["spec_review", "spec_generating", ["user"]],
  ["spec_review", "spec_approved", ["user"]],
  ["spec_review", "needs_info", ["system"]],
  ["spec_approved", "implementing", ["user"]],
  ["implementing", "quality_check", ["agent:implementer"]],
  ["quality_check", "implementing", ["system"]],
  ["quality_check", "impl_review", ["system"]],
  ["quality_check", "escalated", ["system"]],
  ["impl_review", "implementing", ["user"]],
  ["impl_review", "pr_draft", ["user"]],
  ["impl_review", "needs_info", ["system"]],
  ["pr_draft", "in_code_review", ["user"]],
  ["in_code_review", "implementing", ["user"]],
  ["in_code_review", "escalated", ["webhook"]],
  ["in_code_review", "done", ["webhook"]],
  ["escalated", "implementing", ["user"]],
  ["escalated", "spec_generating", ["user"]],
  // Feature 014 (P4): o PR foi mergeado com a tarefa fora da revisão; o código já entrou.
  ["pr_draft", "done", ["webhook"]],
  ["implementing", "done", ["webhook"]],
  ["quality_check", "done", ["webhook"]],
  ["impl_review", "done", ["webhook"]],
  ["escalated", "done", ["webhook"]],
  ["needs_info", "done", ["webhook"]],
];

const ACTORS: Array<[string, TransitionActor]> = [
  ["user", USER],
  ["system", SYSTEM],
  ["webhook", WEBHOOK],
  ["scope_approver", SCOPE_APPROVER],
  ["agent:spec-writer", agent("spec-writer")],
  ["agent:implementer", agent("implementer")],
  ["agent:code-reviewer", agent("code-reviewer")],
];

describe("máquina de estados", () => {
  it("a tabela tem exatamente as 31 transições do glossário", () => {
    expect(TRANSITIONS.map((t) => `${t.from}→${t.to}`).sort()).toEqual(
      GLOSSARY.map(([from, to]) => `${from}→${to}`).sort(),
    );
  });

  it("das 144 combinações de estados, só as 31 do glossário são válidas para algum ator", () => {
    const valid = new Set(GLOSSARY.map(([from, to]) => `${from}→${to}`));
    let invalid = 0;
    for (const from of ISSUE_STATES) {
      for (const to of ISSUE_STATES) {
        const outcomes = ACTORS.map(([, actor]) => decideTransition({ from, to, actor }));
        if (valid.has(`${from}→${to}`)) {
          expect(
            outcomes.some((o) => o.ok),
            `${from}→${to}`,
          ).toBe(true);
        } else {
          invalid += 1;
          for (const outcome of outcomes) {
            expect(outcome, `${from}→${to}`).toEqual({ ok: false, error: "invalid" });
          }
        }
      }
    }
    expect(invalid).toBe(144 - 31);
  });

  it.each(GLOSSARY)("%s → %s: só os atores do glossário", (from, to, allowed) => {
    for (const [label, actor] of ACTORS) {
      const outcome = decideTransition({ from, to, actor });
      if (allowed.includes(label)) expect(outcome.ok, label).toBe(true);
      else expect(outcome, label).toEqual({ ok: false, error: "actor_not_allowed" });
    }
  });

  it.each([
    ["needs_info", "spec_approved"],
    ["spec_review", "pr_draft"],
    ["spec_review", "done"],
  ] as Array<[IssueState, IssueState]>)("exemplo da spec: %s → %s é inválida", (from, to) => {
    expect(decideTransition({ from, to, actor: USER })).toEqual({ ok: false, error: "invalid" });
    expect(invalidTransitionMessage(from, to)).toBe(`Não é possível passar de ${from} para ${to}.`);
  });

  it("para implementing, de fora dos estados do dev, o texto é o da spec 013", () => {
    for (const from of ["ready", "spec_review", "done", "needs_info"] as const) {
      expect(decideTransition({ from, to: "implementing", actor: USER })).toEqual({
        ok: false,
        error: "invalid",
      });
      expect(invalidTransitionMessage(from, "implementing")).toBe(
        "A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor.",
      );
    }
    expect(IMPLEMENTATION_WRONG_STATE_MESSAGE).toBe(
      invalidTransitionMessage("ready", "implementing"),
    );
    // Já em implementing não há transição a fazer: vale o texto geral.
    expect(invalidTransitionMessage("implementing", "implementing")).toBe(
      "Não é possível passar de implementing para implementing.",
    );
  });

  it("abrir os gates sobe a iteração; nenhuma outra transição a sobe (feature 013)", () => {
    for (const [from, to] of GLOSSARY) {
      const starts = ACTORS.some(([, actor]) => {
        const outcome = decideTransition({ from, to, actor });
        return outcome.ok && outcome.effects.startGateIteration === true;
      });
      expect(starts, `${from}→${to}`).toBe(from === "implementing" && to === "quality_check");
    }
  });

  it("quem decide a mudança de escopo só tira a tarefa de needs_info: para ready ou de volta ao checkpoint", () => {
    const decided: IssueState[] = ["ready", "spec_review", "impl_review"];
    for (const to of decided) {
      expect(decideTransition({ from: "needs_info", to, actor: SCOPE_APPROVER }), to).toEqual({
        ok: true,
        effects: {},
      });
      // O dev não tira a tarefa de needs_info.
      expect(decideTransition({ from: "needs_info", to, actor: USER }), to).toEqual({
        ok: false,
        error: "actor_not_allowed",
      });
    }
    for (const [from, to] of GLOSSARY) {
      if (from === "needs_info" && decided.includes(to)) continue;
      expect(decideTransition({ from, to, actor: SCOPE_APPROVER }), `${from}→${to}`).toEqual({
        ok: false,
        error: "actor_not_allowed",
      });
    }
  });

  it("transições que só acontecem pela rota própria", () => {
    const dedicated = GLOSSARY.filter(([from, to]) => hasDedicatedRoute(from, to)).map(
      ([from, to]) => `${from}→${to}`,
    );
    expect(dedicated.sort()).toEqual(
      [
        "spec_generating→spec_review",
        "spec_review→spec_approved",
        // Feature 012: o delta do feedback do checkpoint 2 é salvo pelo `save_spec`.
        "impl_review→implementing",
        // Feature 013: a aprovação do checkpoint 2 abre o PR em rota própria (014).
        "impl_review→pr_draft",
        // Feature 014: o checkpoint 3 marca o PR como pronto na rota de aprovações.
        "pr_draft→in_code_review",
      ].sort(),
    );
  });

  it("entrar em spec_generating guarda o estado anterior; sair dele o limpa", () => {
    for (const from of ["ready", "spec_review", "escalated"] as const) {
      const outcome = decideTransition({ from, to: "spec_generating", actor: USER });
      expect(outcome).toMatchObject({ ok: true, effects: { previousState: from } });
    }
    const saved = decideTransition({
      from: "spec_generating",
      to: "spec_review",
      actor: agent("spec-writer"),
    });
    expect(saved).toMatchObject({ ok: true, effects: { previousState: null } });
    const other = decideTransition({ from: "spec_review", to: "spec_approved", actor: USER });
    expect(other).toMatchObject({ ok: true, effects: {} });
    expect(other.ok && "previousState" in other.effects).toBe(false);
  });

  it("gate_iteration zera ao entrar em implementing vindo de checkpoint ou de escalated", () => {
    const reset = (from: IssueState, actor: TransitionActor) => {
      const outcome = decideTransition({ from, to: "implementing", actor });
      return outcome.ok && outcome.effects.resetGateIteration === true;
    };
    expect(reset("spec_approved", USER)).toBe(true);
    expect(reset("impl_review", USER)).toBe(true);
    expect(reset("in_code_review", USER)).toBe(true);
    // O webhook só registra o pedido do revisor: quem volta a implementar é o dev (2026-12-19).
    expect(
      decideTransition({ from: "in_code_review", to: "implementing", actor: WEBHOOK }),
    ).toEqual({
      ok: false,
      error: "actor_not_allowed",
    });
    expect(reset("quality_check", SYSTEM)).toBe(false);
    expect(reset("escalated", USER)).toBe(true);
  });

  it("timeout de spec_generating: volta ao estado anterior; sem ele, a ready", () => {
    expect(SPEC_GENERATING_TIMEOUT_MS).toBe(2 * 60 * 60 * 1000);
    expect(timeoutTarget("ready")).toBe("ready");
    expect(timeoutTarget("spec_review")).toBe("spec_review");
    expect(timeoutTarget("escalated")).toBe("escalated");
    expect(timeoutTarget(null)).toBe("ready");
    // Estado anterior que não é destino de timeout (dado inconsistente) também volta a ready.
    expect(timeoutTarget("implementing")).toBe("ready");
    for (const target of ["ready", "spec_review", "escalated"] as const) {
      expect(decideTransition({ from: "spec_generating", to: target, actor: SYSTEM }).ok).toBe(
        true,
      );
    }
  });
});

describe("máquina de estados — merge fora da revisão (feature 014, P4)", () => {
  const WITH_PR: IssueState[] = [
    "pr_draft",
    "in_code_review",
    "implementing",
    "quality_check",
    "impl_review",
    "escalated",
    "needs_info",
  ];

  it("só o webhook conclui a tarefa, e só de um estado em que o PR pode existir", () => {
    for (const from of ISSUE_STATES) {
      const outcome = decideTransition({ from, to: "done", actor: WEBHOOK });
      expect(outcome.ok, from).toBe(WITH_PR.includes(from));
      if (outcome.ok) expect(outcome.effects).toEqual({});
      expect(decideTransition({ from, to: "done", actor: USER }).ok, from).toBe(false);
    }
  });
});
