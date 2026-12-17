import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import {
  gateRunInputSchema,
  issueKeySchema,
  listGateRunsQuerySchema,
  type GateRunInput,
  type GateRunList,
  type GateRunRecorded,
  type ListGateRunsQuery,
} from "@issue-pilot/contracts";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { GatesService } from "./gates.service.js";

const issueKeyParam = new ZodPipe(issueKeySchema);

@Controller("issues/:issueKey/gate-runs")
export class GatesController {
  constructor(private readonly gates: GatesService) {}

  /** GET /issues/{issueKey}/gate-runs (listGateRuns): mesma regra de acesso de `getIssue`. */
  @Get()
  list(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Query(new ZodPipe(listGateRunsQuerySchema)) query: ListGateRunsQuery,
  ): Promise<GateRunList> {
    return this.gates.list(auth, issueKey, query);
  }

  /** POST /issues/{issueKey}/gate-runs (recordGateRun; MCP `record_gate_result`). */
  @Post()
  @RequirePermission("pipeline.execute", { anyScope: true })
  record(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Body(new ZodPipe(gateRunInputSchema)) input: GateRunInput,
  ): Promise<GateRunRecorded> {
    return this.gates.record(auth, issueKey, input);
  }
}
