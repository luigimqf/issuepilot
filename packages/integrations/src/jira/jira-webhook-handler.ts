// Webhooks do Jira para apps OAuth 2.0 (ADR-0008): o Jira assina cada entrega com um JWT HS256 no cabeçalho
// `Authorization`, usando o client secret do app. A verificação não faz rede e roda antes do banco.
import { errors as joseErrors, jwtVerify } from "jose";
import type {
  IncomingWebhook,
  WebhookEvent,
  WebhookHandler,
  WebhookVerification,
} from "../webhooks/webhook-handler.js";

export interface JiraWebhookHandlerConfig {
  clientSecret: string;
  now?: () => Date;
}

export class JiraWebhookHandler implements WebhookHandler {
  private readonly key: Uint8Array;

  constructor(private readonly config: JiraWebhookHandlerConfig) {
    if (!config.clientSecret) throw new Error("JIRA_OAUTH_CLIENT_SECRET não definido.");
    this.key = new TextEncoder().encode(config.clientSecret);
  }

  async verify(request: IncomingWebhook): Promise<WebhookVerification> {
    const header = request.headers.authorization ?? "";
    const match = /^(?:Bearer|JWT)\s+(\S+)$/i.exec(header);
    if (!match) return { valid: false, reason: "missing_signature" };
    try {
      await jwtVerify(match[1]!, this.key, {
        algorithms: ["HS256"],
        requiredClaims: ["exp"],
        currentDate: this.config.now?.(),
      });
    } catch (error) {
      return {
        valid: false,
        reason: error instanceof joseErrors.JWTExpired ? "expired" : "bad_signature",
      };
    }
    const deliveryId = request.headers["x-atlassian-webhook-identifier"];
    if (!deliveryId) return { valid: false, reason: "missing_delivery_id" };
    return { valid: true, deliveryId, eventType: eventType(request.rawBody) };
  }

  /** A conversão em eventos de domínio chega na feature 009. */
  toDomainEvents(_payload: unknown): WebhookEvent[] {
    return [];
  }
}

function eventType(rawBody: Buffer): string {
  try {
    const body = JSON.parse(rawBody.toString("utf8")) as { webhookEvent?: unknown };
    return typeof body.webhookEvent === "string" ? body.webhookEvent : "unknown";
  } catch {
    return "unknown";
  }
}
