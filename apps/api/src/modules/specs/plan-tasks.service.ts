// Execução do plano (RF-021; feature 013): o `implementer`, no Claude Code do dev, marca cada tarefa do plano
// concluída com o commit, ou registra a reversão de uma tarefa invalidada que já tinha sido feita.
import { Inject, Injectable } from "@nestjs/common";
import { GATE_MESSAGES, type PlanTask, type PlanTaskChangeInput } from "@issue-pilot/contracts";
import { appendEvent, issuesRepo, specsRepo, type DbClient } from "@issue-pilot/db";
import { decidePlanTaskChange, IMPLEMENTATION_WRONG_STATE_MESSAGE } from "@issue-pilot/domain";
import { ApiError } from "../../common/errors/api-error.js";
import { actorOf } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";
import { findExecutableIssue } from "../workflow/issue-access.js";
import { toPlanTask } from "./mappers.js";

@Injectable()
export class PlanTasksService {
  constructor(@Inject(DB_CLIENT) private readonly db: DbClient) {}

  /** PATCH /issues/{issueKey}/plan-tasks/{code} (completePlanTask; MCP `complete_plan_task`). */
  async change(
    auth: UserAuth,
    issueKey: string,
    code: string,
    input: PlanTaskChangeInput,
  ): Promise<PlanTask> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await findExecutableIssue(tx, auth, issueKey);
      // Com a linha travada: abrir os gates ou salvar outra versão da spec espera esta gravação.
      const issue = (await issuesRepo.findById(tx, found.id, { lock: "update" })) ?? found;
      if (issue.state !== "implementing") {
        throw ApiError.conflict(IMPLEMENTATION_WRONG_STATE_MESSAGE, "INVALID_TRANSITION");
      }
      const spec = await specsRepo.findSpecByIssue(tx, issue.id);
      const task = spec?.tasks.find((item) => item.code === code);
      if (!spec || !task) throw ApiError.notFound();

      const notChangeable = () =>
        ApiError.conflict(GATE_MESSAGES.taskNotChangeable(task.code, task.status));
      const { commitSha } = input;
      const decision = decidePlanTaskChange({ task, status: input.status, commitSha });
      if (!decision.ok) throw notChangeable();
      if (decision.change === "none") return toPlanTask(task);

      const completing = decision.change === "complete";
      const row = completing
        ? await specsRepo.completePlanTask(tx, spec.spec.id, code, commitSha)
        : await specsRepo.revertPlanTask(tx, spec.spec.id, code, commitSha);
      if (!row) throw notChangeable();
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: completing ? "plan_task.completed" : "plan_task.reverted",
        ...actorOf(auth),
        projectId: issue.projectId,
        issueId: issue.id,
        specVersion: spec.spec.currentVersion,
        payload: { code, commitSha },
      });
      return toPlanTask(row);
    });
  }
}
