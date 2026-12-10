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
import { JiraWebhooksService } from "./jira-webhooks.service.js";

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
 * POST /webhooks/jira (receiveJiraWebhook; URL única do app, ADR-0012): público; a autenticação é o JWT do
 * app OAuth no header `Authorization` (HS256 com o client secret), verificado antes de qualquer leitura do
 * banco.
 */
@Controller()
export class JiraWebhooksController {
  private readonly logger = new Logger(JiraWebhooksController.name);

  constructor(
    @Inject(INTEGRATION_PROVIDERS) private readonly providers: IntegrationProviders,
    private readonly webhooks: JiraWebhooksService,
  ) {}

  @Post("webhooks/jira")
  @Public()
  @HttpCode(202)
  async receive(
    @Req() req: RawBodyRequest<WebhookRequest>,
    @Res({ passthrough: true }) res: WebhookResponse,
  ): Promise<void> {
    const rawBody = req.rawBody ?? Buffer.alloc(0);
    const verification = await this.providers.jiraWebhooks.verify({
      headers: {
        authorization: header(req, "authorization"),
        "x-atlassian-webhook-identifier": header(req, "x-atlassian-webhook-identifier"),
      },
      rawBody,
    });
    if (!verification.valid) {
      this.logger.warn(`Webhook do Jira recusado: ${verification.reason}`);
      throw ApiError.unauthorized("Assinatura do webhook inválida.");
    }
    let payload: unknown = null;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      // JSON inválido já foi recusado pelo parser da API (400). Aqui só chega corpo vazio ou de outro tipo de
      // conteúdo: sem `matchedWebhookIds`, a entrega é ignorada (200) sem gravar nada.
    }
    const outcome = await this.webhooks.handle({
      deliveryId: verification.deliveryId,
      eventType: verification.eventType,
      cloudId: verification.externalAccountId,
      payload,
    });
    if (outcome === "ignored") res.status(200);
  }
}
