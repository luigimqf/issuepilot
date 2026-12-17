import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from "@nestjs/common";
import {
  approvalInputSchema,
  issueContextQuerySchema,
  issueKeySchema,
  PLAN_TASK_CODE_PATTERN,
  planTaskChangeSchema,
  ruleConflictCheckInputSchema,
  specVersionInputSchema,
  type ApprovalInput,
  type Issue,
  type IssueContext,
  type IssueContextQuery,
  type PlanTask,
  type PlanTaskChangeInput,
  type RuleConflictCheck,
  type RuleConflictCheckInput,
  type Spec,
  type SpecVersion,
  type SpecVersionInput,
} from "@issue-pilot/contracts";
import { z } from "zod";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { PlanTasksService } from "./plan-tasks.service.js";
import { SpecContextService } from "./spec-context.service.js";
import { SpecsService } from "./specs.service.js";

const issueKeyParam = new ZodPipe(issueKeySchema);
const taskCodeParam = new ZodPipe(z.string().regex(new RegExp(PLAN_TASK_CODE_PATTERN)));
const versionParam = new ZodPipe(z.coerce.number().int().min(1));

// O projeto vem da tarefa gravada: o guard barra quem não tem `pipeline.execute` em lugar nenhum (403, antes
// da validação do corpo) e o service confere o projeto da tarefa (404 fora dele).
@Controller("issues/:issueKey")
export class SpecsController {
  constructor(
    private readonly specs: SpecsService,
    private readonly contexts: SpecContextService,
    private readonly planTasks: PlanTasksService,
  ) {}

  /** GET /issues/{issueKey}/context (getIssueContext; MCP `get_issue_context`). */
  @Get("context")
  @RequirePermission("pipeline.execute", { anyScope: true })
  context(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Query(new ZodPipe(issueContextQuerySchema)) query: IssueContextQuery,
  ): Promise<IssueContext> {
    return this.contexts.context(auth, issueKey, query);
  }

  // Leitura: mesma regra de `GET /issues/{issueKey}` (algum papel no projeto da tarefa).

  /** GET /issues/{issueKey}/spec (getSpec). */
  @Get("spec")
  current(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
  ): Promise<Spec> {
    return this.specs.current(auth, issueKey);
  }

  /** GET /issues/{issueKey}/spec/versions/{version} (getSpecVersion). */
  @Get("spec/versions/:version")
  version(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Param("version", versionParam) version: number,
  ): Promise<SpecVersion> {
    return this.specs.version(auth, issueKey, version);
  }

  /** POST /issues/{issueKey}/spec/versions (saveSpecVersion; MCP `save_spec`). */
  @Post("spec/versions")
  @RequirePermission("pipeline.execute", { anyScope: true })
  save(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Body(new ZodPipe(specVersionInputSchema)) input: SpecVersionInput,
  ): Promise<Spec> {
    return this.specs.save(auth, issueKey, input);
  }

  /** PATCH /issues/{issueKey}/plan-tasks/{code} (completePlanTask; MCP `complete_plan_task`). */
  @Patch("plan-tasks/:code")
  @RequirePermission("pipeline.execute", { anyScope: true })
  changePlanTask(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Param("code", taskCodeParam) code: string,
    @Body(new ZodPipe(planTaskChangeSchema)) input: PlanTaskChangeInput,
  ): Promise<PlanTask> {
    return this.planTasks.change(auth, issueKey, code, input);
  }

  /** POST /issues/{issueKey}/approvals (approveCheckpoint; `/issue-pilot:approve`). */
  @Post("approvals")
  @HttpCode(200)
  @RequirePermission("pipeline.execute", { anyScope: true })
  approve(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Body(new ZodPipe(approvalInputSchema)) input: ApprovalInput,
  ): Promise<Issue> {
    return this.specs.approve(auth, issueKey, input);
  }
}

@Controller("rule-conflict-checks")
export class RuleConflictChecksController {
  constructor(private readonly specs: SpecsService) {}

  /** POST /rule-conflict-checks (checkRuleConflict; MCP `check_rule_conflict`). */
  @Post()
  @HttpCode(200)
  @RequirePermission("pipeline.execute", { anyScope: true })
  check(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(ruleConflictCheckInputSchema)) input: RuleConflictCheckInput,
  ): Promise<RuleConflictCheck> {
    return this.specs.checkConflict(auth, input);
  }
}
