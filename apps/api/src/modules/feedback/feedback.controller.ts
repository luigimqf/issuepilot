import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import {
  feedbackInputSchema,
  issueKeySchema,
  type Feedback,
  type FeedbackInput,
} from "@issue-pilot/contracts";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { FeedbackService } from "./feedback.service.js";

const issueKeyParam = new ZodPipe(issueKeySchema);

// O projeto vem da tarefa gravada: o guard barra quem não tem `pipeline.execute` em lugar nenhum (403, antes
// da validação do corpo) e o service confere o projeto da tarefa (404 fora dele).
@Controller("issues/:issueKey/feedback")
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  /** GET /issues/{issueKey}/feedback (listFeedback): mesma regra de `GET /issues/{issueKey}`. */
  @Get()
  list(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
  ): Promise<{ data: Feedback[] }> {
    return this.feedback.list(auth, issueKey);
  }

  /** POST /issues/{issueKey}/feedback (submitFeedback; `/issue-pilot:feedback`). */
  @Post()
  @RequirePermission("pipeline.execute", { anyScope: true })
  submit(
    @CurrentAuth() auth: UserAuth,
    @Param("issueKey", issueKeyParam) issueKey: string,
    @Body(new ZodPipe(feedbackInputSchema)) input: FeedbackInput,
  ): Promise<Feedback> {
    return this.feedback.submit(auth, issueKey, input);
  }
}
