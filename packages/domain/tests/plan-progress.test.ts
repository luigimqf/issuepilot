import { describe, expect, it } from "vitest";
import { decidePlanTaskChange, pendingDelta, type PlanTaskProgress } from "../src/index.js";

const at = new Date("2026-12-16T12:00:00Z");
const task = (over: Partial<PlanTaskProgress> & { code?: string } = {}) => ({
  code: "T-1",
  status: "pending" as const,
  completedAt: null,
  completedCommitSha: null,
  revertedAt: null,
  revertedCommitSha: null,
  ...over,
});

describe("delta da execução (spec 013, P1)", () => {
  it("traz as pendentes e as invalidadas que já tinham sido concluídas e não foram revertidas", () => {
    const tasks = [
      task({ code: "T-1", status: "done", completedAt: at }),
      task({ code: "T-2", status: "invalidated", completedAt: at }),
      task({ code: "T-3", status: "invalidated" }),
      task({ code: "T-4", status: "invalidated", completedAt: at, revertedAt: at }),
      task({ code: "T-5" }),
    ];
    expect(pendingDelta(tasks).map((item) => item.code)).toEqual(["T-2", "T-5"]);
    expect(pendingDelta([])).toEqual([]);
  });
});

describe("marcar uma tarefa do plano", () => {
  const decide = (current: PlanTaskProgress, status: "done" | "reverted", commitSha = "abc1234") =>
    decidePlanTaskChange({ task: current, status, commitSha });

  it("done conclui uma pendente; reverted registra a reversão de uma invalidada já concluída", () => {
    expect(decide(task(), "done")).toEqual({ ok: true, change: "complete" });
    expect(decide(task({ status: "invalidated", completedAt: at }), "reverted")).toEqual({
      ok: true,
      change: "revert",
    });
  });

  it("repetir com o mesmo commit não grava de novo", () => {
    const done = task({ status: "done", completedAt: at, completedCommitSha: "abc1234" });
    expect(decide(done, "done")).toEqual({ ok: true, change: "none" });
    const reverted = task({
      status: "invalidated",
      completedAt: at,
      revertedAt: at,
      revertedCommitSha: "abc1234",
    });
    expect(decide(reverted, "reverted")).toEqual({ ok: true, change: "none" });
  });

  it.each([
    [
      "concluída com outro commit",
      task({ status: "done", completedAt: at, completedCommitSha: "fff0000" }),
      "done",
    ],
    ["invalidada não volta a done", task({ status: "invalidated", completedAt: at }), "done"],
    ["pendente não tem o que reverter", task(), "reverted"],
    [
      "concluída e ainda válida não é revertida",
      task({ status: "done", completedAt: at }),
      "reverted",
    ],
    ["invalidada que nunca foi feita", task({ status: "invalidated" }), "reverted"],
    [
      "já revertida com outro commit",
      task({
        status: "invalidated",
        completedAt: at,
        revertedAt: at,
        revertedCommitSha: "fff0000",
      }),
      "reverted",
    ],
  ] as const)("%s: recusada", (_label, current, status) => {
    expect(decide(current, status)).toEqual({ ok: false, error: "not_changeable" });
  });
});
