import {
  Controller,
  HttpCode,
  Inject,
  Logger,
  Post,
  Req,
  Res,
  type RawBodyRequest,
} from "@nestjs/common";
import type { IntegrationProviders } from "@issue-pilot/integrations";
import { ApiError } from "../../common/errors/api-error.js";
import { Public } from "../../common/guards/decorators.js";
import { INTEGRATION_PROVIDERS } from "../../infra/tokens.js";
import { GithubWebhooksService } from "./github-webhooks.service.js";

interface WebhookRequest {
  headers: Record<string, string | string[] | undefined>;
}

interface WebhookResponse {
  status(code: number): unknown;
}

const header = (req: WebhookRequest, name: string) => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/**
 * POST /webhooks/github (receiveGithubWebhook): público; a autenticação é a assinatura HMAC do corpo cru
 * (`rawBody: true` na criação da app), verificada antes de qualquer leitura do banco.
 */
@Controller()
export class GithubWebhooksController {
  private readonly logger = new Logger(GithubWebhooksController.name);

  constructor(
    @Inject(INTEGRATION_PROVIDERS) private readonly providers: IntegrationProviders,
    private readonly webhooks: GithubWebhooksService,
  ) {}

  @Post("webhooks/github")
  @Public()
  @HttpCode(202)
  async receive(
    @Req() req: RawBodyRequest<WebhookRequest>,
    @Res({ passthrough: true }) res: WebhookResponse,
  ): Promise<void> {
    const rawBody = req.rawBody ?? Buffer.alloc(0);
    const verification = await this.providers.githubWebhooks.verify({
      headers: {
        "x-hub-signature-256": header(req, "x-hub-signature-256"),
        "x-github-event": header(req, "x-github-event"),
        "x-github-delivery": header(req, "x-github-delivery"),
      },
      rawBody,
    });
    if (!verification.valid) {
      this.logger.warn(`Webhook do GitHub recusado: ${verification.reason}`);
      throw ApiError.unauthorized("Assinatura do webhook inválida.");
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      res.status(200);
      return;
    }
    const outcome = await this.webhooks.handle({
      deliveryId: verification.deliveryId,
      eventType: verification.eventType,
      payload,
    });
    if (outcome === "ignored") res.status(200);
  }
}
