// Execução do plano (RF-021; feature 013). Pura: o que a próxima execução ainda tem a fazer e o que pode ser
// marcado numa tarefa do plano. Tarefa `invalidated` não muda mais de status: a que já tinha sido concluída
// ganha o registro da reversão (spec 013, P1), e o que a substitui é sempre uma tarefa nova.
import type { PlanTaskStatus } from "./validation.js";

export interface PlanTaskProgress {
  status: PlanTaskStatus;
  completedAt: Date | string | null;
  completedCommitSha: string | null;
  revertedAt: Date | string | null;
  revertedCommitSha: string | null;
}

/** Invalidada depois de concluída, e ainda não revertida no código. */
const awaitsRevert = (task: Pick<PlanTaskProgress, "status" | "completedAt" | "revertedAt">) =>
  task.status === "invalidated" && task.completedAt !== null && task.revertedAt === null;

/** O delta: as pendentes (implementar) e as que esperam reversão. */
export function pendingDelta<
  T extends Pick<PlanTaskProgress, "status" | "completedAt" | "revertedAt">,
>(tasks: readonly T[]): T[] {
  return tasks.filter((task) => task.status === "pending" || awaitsRevert(task));
}

export type PlanTaskChangeDecision =
  /** `none`: a mesma chamada repetida (mesmo commit); nada a gravar. */
  { ok: true; change: "complete" | "revert" | "none" } | { ok: false; error: "not_changeable" };

export function decidePlanTaskChange(input: {
  task: PlanTaskProgress;
  status: "done" | "reverted";
  commitSha: string;
}): PlanTaskChangeDecision {
  const { task, commitSha } = input;
  if (input.status === "done") {
    if (task.status === "pending") return { ok: true, change: "complete" };
    if (task.status === "done" && task.completedCommitSha === commitSha) {
      return { ok: true, change: "none" };
    }
  } else {
    if (awaitsRevert(task)) return { ok: true, change: "revert" };
    if (task.revertedAt !== null && task.revertedCommitSha === commitSha) {
      return { ok: true, change: "none" };
    }
  }
  return { ok: false, error: "not_changeable" };
}
