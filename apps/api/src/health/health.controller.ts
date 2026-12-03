import { Controller, Get } from "@nestjs/common";
import type { HealthResponse } from "@issue-pilot/contracts";

/** GET /health (operationId getHealth). Público: usado pelo health check do ALB. */
@Controller("health")
export class HealthController {
  @Get()
  getHealth(): HealthResponse {
    return { status: "ok" };
  }
}
