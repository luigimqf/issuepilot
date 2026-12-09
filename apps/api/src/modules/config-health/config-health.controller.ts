import { Controller, Get, Query } from "@nestjs/common";
import {
  configHealthQuerySchema,
  type ConfigHealthQuery,
  type HealthReport,
} from "@issue-pilot/contracts";
import { CurrentAuth } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { ConfigHealthService } from "./config-health.service.js";

@Controller("config-health")
export class ConfigHealthController {
  constructor(private readonly health: ConfigHealthService) {}

  /**
   * GET /config-health (getConfigHealth). A permissão depende do escopo pedido (`config_health.read`, ou
   * `pipeline.execute` com `repositoryId`), então é conferida no service, não no guard.
   */
  @Get()
  get(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(configHealthQuerySchema)) query: ConfigHealthQuery,
  ): Promise<HealthReport> {
    return this.health.report(auth, query);
  }
}
