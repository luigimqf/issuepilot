import { Controller, Get } from "@nestjs/common";
import { Public } from "../common/guards/decorators.js";
import type { HealthResponse } from "@issue-pilot/contracts";

/** GET /health (operationId getHealth). Público: usado pelo health check do ALB. */
@Public()
@Controller("health")
export class HealthController {
  @Get()
  getHealth(): HealthResponse {
    return { status: "ok" };
  }
}
