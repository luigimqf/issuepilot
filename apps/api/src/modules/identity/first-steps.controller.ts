import { Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { firstStepIdSchema, type FirstStepId, type FirstSteps } from "@issue-pilot/contracts";
import { ConsoleSessionOnly, CurrentAuth } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { FirstStepsService } from "./first-steps.service.js";

/** Primeiros passos do próprio usuário (feature 016). Só a sessão do console; nenhuma permissão é exigida. */
@Controller("me/first-steps")
@ConsoleSessionOnly()
export class FirstStepsController {
  constructor(private readonly firstSteps: FirstStepsService) {}

  /** GET /me/first-steps (getFirstSteps). */
  @Get()
  get(@CurrentAuth() auth: UserAuth): Promise<FirstSteps> {
    return this.firstSteps.get(auth);
  }

  /** POST /me/first-steps/dismiss (dismissFirstSteps). */
  @Post("dismiss")
  @HttpCode(204)
  dismiss(@CurrentAuth() auth: UserAuth): Promise<void> {
    return this.firstSteps.dismiss(auth);
  }

  /** POST /me/first-steps/{step}/acknowledge (acknowledgeFirstStep). */
  @Post(":step/acknowledge")
  @HttpCode(200)
  acknowledge(
    @CurrentAuth() auth: UserAuth,
    @Param("step", new ZodPipe(firstStepIdSchema)) step: FirstStepId,
  ): Promise<FirstSteps> {
    return this.firstSteps.acknowledge(auth, step);
  }
}
