import { Body, Controller, HttpCode, Param, Post } from "@nestjs/common";
import {
  issueCommentInputSchema,
  issueKeySchema,
  issueTransitionInputSchema,
  type Issue,
  type IssueCommentInput,
  type IssueTransitionInput,
} from "@issue-pilot/contracts";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { WorkflowService } from "./workflow.service.js";

const issueKeyParam = new ZodPipe(issueKeySchema);

// O projeto vem da tarefa gravada: o guard barra quem não tem `pipeline.execute` em lugar nenhum (403,
// antes da validação do corpo) e o service confere o projeto da tarefa.
@Controller("issues")
export class IssuesController {
  constructor(private readonly workflow: WorkflowService) {}

  /** POST /issues/{issueKey}/transitions (transitionIssue; MCP `transition_issue`). */
  @Post(":issueKey/transitions")
  @HttpCode(200)
  @RequirePermission("pipeline.execute", { anyScope: true })
  transition(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Body(new ZodPipe(issueTransitionInputSchema)) input: IssueTransitionInput,
  ): Promise<Issue> {
    return this.workflow.transition(auth, issueKey, input);
  }

  /** POST /issues/{issueKey}/comments (addIssueComment; MCP `add_issue_comment`). */
  @Post(":issueKey/comments")
  @HttpCode(202)
  @RequirePermission("pipeline.execute", { anyScope: true })
  async comment(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Body(new ZodPipe(issueCommentInputSchema)) input: IssueCommentInput,
  ): Promise<void> {
    await this.workflow.comment(auth, issueKey, input);
  }
}
