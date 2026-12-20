import { Body, Controller, Get, HttpCode, Param, Post, Res } from "@nestjs/common";
import {
  approvalInputSchema,
  issueKeySchema,
  pullRequestInputSchema,
  type ApprovalInput,
  type Issue,
  type PullRequest,
  type PullRequestContext,
  type PullRequestInput,
} from "@issue-pilot/contracts";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { SpecsService } from "../specs/specs.service.js";
import { PullRequestsService } from "./pull-requests.service.js";

const issueKeyParam = new ZodPipe(issueKeySchema);

interface StatusResponse {
  status(code: number): unknown;
}

// O projeto vem da tarefa gravada: o guard barra quem não tem `pipeline.execute` em lugar nenhum (403, antes
// da validação do corpo) e o service confere o projeto da tarefa (404 fora dele).
@Controller("issues/:issueKey")
export class PullRequestsController {
  constructor(
    private readonly pullRequests: PullRequestsService,
    private readonly specs: SpecsService,
  ) {}

  /**
   * POST /issues/{issueKey}/approvals (approveCheckpoint; `/issue-pilot:approve`): o plano (feature 011), a
   * implementação e o PR (feature 014). Cada checkpoint só vale no estado dele.
   */
  @Post("approvals")
  @HttpCode(200)
  @RequirePermission("pipeline.execute", { anyScope: true })
  approve(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Body(new ZodPipe(approvalInputSchema)) input: ApprovalInput,
  ): Promise<Issue> {
    if (input.checkpoint === "implementation") {
      return this.pullRequests.approveImplementation(auth, issueKey, input);
    }
    if (input.checkpoint === "pull_request") {
      return this.pullRequests.approvePullRequest(auth, issueKey, input);
    }
    return this.specs.approve(auth, issueKey, input);
  }

  // Leitura: mesma regra de `GET /issues/{issueKey}` (algum papel no projeto da tarefa).

  /** GET /issues/{issueKey}/pull-request (getPullRequest). */
  @Get("pull-request")
  get(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
  ): Promise<PullRequest> {
    return this.pullRequests.get(auth, issueKey);
  }

  /** GET /issues/{issueKey}/pull-request/context (getPullRequestContext; MCP `get_pull_request_context`). */
  @Get("pull-request/context")
  @RequirePermission("pipeline.execute", { anyScope: true })
  context(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
  ): Promise<PullRequestContext> {
    return this.pullRequests.context(auth, issueKey);
  }

  /** POST /issues/{issueKey}/pull-request (openPullRequest; MCP `open_pull_request`). */
  @Post("pull-request")
  @RequirePermission("pipeline.execute", { anyScope: true })
  async open(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Body(new ZodPipe(pullRequestInputSchema)) input: PullRequestInput,
    @Res({ passthrough: true }) res: StatusResponse,
  ): Promise<PullRequest> {
    const { pullRequest, reused } = await this.pullRequests.open(auth, issueKey, input);
    // 201 para o PR novo; 200 para o PR reaproveitado.
    res.status(reused ? 200 : 201);
    return pullRequest;
  }
}
