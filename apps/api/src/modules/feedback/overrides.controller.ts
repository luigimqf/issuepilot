import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import {
  overrideDecisionInputSchema,
  overrideListQuerySchema,
  overrideRequestInputSchema,
  type Override,
  type OverrideDecisionInput,
  type OverrideRequestInput,
} from "@issue-pilot/contracts";
import { z } from "zod";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { OverridesService } from "./overrides.service.js";

const idParam = new ZodPipe(z.uuid());

// O projeto vem da tarefa do feedback: o guard barra quem não tem a permissão em lugar nenhum (403) e o
// service confere o projeto (404 fora dele, 403 sem a permissão ali).
@Controller("feedback/:feedbackId/overrides")
export class OverrideRequestsController {
  constructor(private readonly overrides: OverridesService) {}

  /** POST /feedback/{feedbackId}/overrides (requestOverride). */
  @Post()
  @RequirePermission("pipeline.execute", { anyScope: true })
  request(
    @CurrentAuth() auth: UserAuth,
    @Param("feedbackId", idParam) feedbackId: string,
    @Body(new ZodPipe(overrideRequestInputSchema)) input: OverrideRequestInput,
  ): Promise<{ data: Override[] }> {
    return this.overrides.request(auth, feedbackId, input);
  }
}

@Controller("overrides")
export class OverridesController {
  constructor(private readonly overrides: OverridesService) {}

  /** GET /overrides (listOverrides): tela Aprovações pendentes. */
  @Get()
  @RequirePermission("overrides.approve", { anyScope: true })
  list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(overrideListQuerySchema)) query: z.output<typeof overrideListQuerySchema>,
  ): Promise<{ data: Override[] }> {
    return this.overrides.list(auth, query.status);
  }

  /** POST /overrides/{overrideId}/decision (decideOverride). */
  @Post(":overrideId/decision")
  @HttpCode(200)
  @RequirePermission("overrides.approve", { anyScope: true })
  decide(
    @CurrentAuth() auth: UserAuth,
    @Param("overrideId", idParam) overrideId: string,
    @Body(new ZodPipe(overrideDecisionInputSchema)) input: OverrideDecisionInput,
  ): Promise<Override> {
    return this.overrides.decide(auth, overrideId, input);
  }
}
