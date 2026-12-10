import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import {
  issueCommentInputSchema,
  issueKeySchema,
  issueTransitionInputSchema,
  listIssuesQuerySchema,
  type Issue,
  type IssueCommentInput,
  type IssueDetail,
  type IssueList,
  type IssueStatus,
  type IssueTransitionInput,
  type ListIssuesQuery,
} from "@issue-pilot/contracts";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { IssueQueryService } from "./issue-query.service.js";
import { WorkflowService } from "./workflow.service.js";

const issueKeyParam = new ZodPipe(issueKeySchema);

// O projeto vem da tarefa gravada: o guard barra quem não tem `pipeline.execute` em lugar nenhum (403,
// antes da validação do corpo) e o service confere o projeto da tarefa.
@Controller("issues")
export class IssuesController {
  constructor(
    private readonly workflow: WorkflowService,
    private readonly issues: IssueQueryService,
  ) {}

  // Leitura (feature 010): qualquer usuário autenticado; o service limita aos projetos em que ele tem papel.

  /** GET /issues (listIssues; MCP `list_issues`). */
  @Get()
  list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(listIssuesQuerySchema)) query: ListIssuesQuery,
  ): Promise<IssueList> {
    return this.issues.list(auth, query);
  }

  /** GET /issues/{issueKey} (getIssue; MCP `get_issue`). */
  @Get(":issueKey")
  detail(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
  ): Promise<IssueDetail> {
    return this.issues.detail(auth, issueKey);
  }

  /** GET /issues/{issueKey}/status (getIssueStatus; MCP `get_issue_status`). */
  @Get(":issueKey/status")
  status(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
  ): Promise<IssueStatus> {
    return this.issues.status(auth, issueKey);
  }

  /** POST /issues/{issueKey}/dor-validation (validateIssueReadiness). */
  @Post(":issueKey/dor-validation")
  @HttpCode(200)
  @RequirePermission("pipeline.execute", { anyScope: true })
  revalidate(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
  ): Promise<Issue> {
    return this.issues.revalidate(auth, issueKey);
  }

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
