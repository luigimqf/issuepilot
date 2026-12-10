import { describe, expect, it } from "vitest";
import {
  decideTransition,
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
const agent = (name: string): TransitionActor => ({ type: "agent", agent: name });

/** As 23 transições do glossário (specs/glossario.md › Estados e ciclos de vida) e quem pode cada uma. */
const GLOSSARY: Array<[IssueState, IssueState, string[]]> = [
  ["needs_info", "ready", ["system"]],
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
  ["in_code_review", "implementing", ["webhook"]],
  ["in_code_review", "escalated", ["webhook"]],
  ["in_code_review", "done", ["webhook"]],
  ["escalated", "implementing", ["user"]],
  ["escalated", "spec_generating", ["user"]],
];

const ACTORS: Array<[string, TransitionActor]> = [
  ["user", USER],
  ["system", SYSTEM],
  ["webhook", WEBHOOK],
  ["agent:spec-writer", agent("spec-writer")],
  ["agent:implementer", agent("implementer")],
  ["agent:code-reviewer", agent("code-reviewer")],
];

describe("máquina de estados", () => {
  it("a tabela tem exatamente as 23 transições do glossário", () => {
    expect(TRANSITIONS.map((t) => `${t.from}→${t.to}`).sort()).toEqual(
      GLOSSARY.map(([from, to]) => `${from}→${to}`).sort(),
    );
  });

  it("das 144 combinações de estados, só as 23 do glossário são válidas para algum ator", () => {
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
    expect(invalid).toBe(144 - 23);
  });

  it.each(GLOSSARY)("%s → %s: só os atores do glossário", (from, to, allowed) => {
    for (const [label, actor] of ACTORS) {
      const outcome = decideTransition({ from, to, actor });
      if (allowed.includes(label)) expect(outcome.ok, label).toBe(true);
      else expect(outcome, label).toEqual({ ok: false, error: "actor_not_allowed" });
    }
  });

  it.each([
    ["ready", "implementing"],
    ["needs_info", "spec_review"],
    ["spec_review", "pr_draft"],
    ["done", "implementing"],
    ["quality_check", "done"],
  ] as Array<[IssueState, IssueState]>)("exemplo da spec: %s → %s é inválida", (from, to) => {
    expect(decideTransition({ from, to, actor: USER })).toEqual({ ok: false, error: "invalid" });
    expect(invalidTransitionMessage(from, to)).toBe(`Não é possível passar de ${from} para ${to}.`);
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

  it("gate_iteration zera ao entrar em implementing vindo de checkpoint", () => {
    const reset = (from: IssueState, actor: TransitionActor) => {
      const outcome = decideTransition({ from, to: "implementing", actor });
      return outcome.ok && outcome.effects.resetGateIteration === true;
    };
    expect(reset("spec_approved", USER)).toBe(true);
    expect(reset("impl_review", USER)).toBe(true);
    expect(reset("in_code_review", WEBHOOK)).toBe(true);
    expect(reset("quality_check", SYSTEM)).toBe(false);
    expect(reset("escalated", USER)).toBe(false);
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
