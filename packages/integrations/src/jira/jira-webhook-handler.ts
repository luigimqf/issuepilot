// Webhooks do Jira para apps OAuth 2.0 (ADR-0008): o Jira assina cada entrega com um JWT HS256 no cabeçalho
// `Authorization`, usando o client secret do app. A verificação não faz rede e roda antes do banco.
// Claims de uma entrega real (Registro da T27 da 002): `iss` = client id do app e `context.cloudId` = site
// que entregou. Os dois são exigidos; o `cloudId` volta na verificação para a 009 comparar com o site da
// integração da rota (webhook órfão de um site anterior entrega com JWT válido).
import { errors as joseErrors, jwtVerify } from "jose";
import type {
  IncomingWebhook,
  WebhookEvent,
  WebhookHandler,
  WebhookRejection,
  WebhookVerification,
} from "../webhooks/webhook-handler.js";

export interface JiraWebhookHandlerConfig {
  clientId: string;
  clientSecret: string;
  now?: () => Date;
}

export class JiraWebhookHandler implements WebhookHandler {
  private readonly key: Uint8Array;

  constructor(private readonly config: JiraWebhookHandlerConfig) {
    if (!config.clientId) throw new Error("JIRA_OAUTH_CLIENT_ID não definido.");
    if (!config.clientSecret) throw new Error("JIRA_OAUTH_CLIENT_SECRET não definido.");
    this.key = new TextEncoder().encode(config.clientSecret);
  }

  async verify(request: IncomingWebhook): Promise<WebhookVerification> {
    const header = request.headers.authorization ?? "";
    const match = /^(?:Bearer|JWT)\s+(\S+)$/i.exec(header);
    if (!match) return { valid: false, reason: "missing_signature" };
    let cloudId: string | null;
    try {
      const { payload } = await jwtVerify(match[1]!, this.key, {
        algorithms: ["HS256"],
        requiredClaims: ["exp", "iss"],
        issuer: this.config.clientId,
        currentDate: this.config.now?.(),
      });
      cloudId = cloudIdOf(payload.context);
    } catch (error) {
      return { valid: false, reason: rejectionOf(error) };
    }
    if (!cloudId) return { valid: false, reason: "invalid_claims" };
    const deliveryId = request.headers["x-atlassian-webhook-identifier"];
    if (!deliveryId) return { valid: false, reason: "missing_delivery_id" };
    return {
      valid: true,
      deliveryId,
      eventType: eventType(request.rawBody),
      externalAccountId: cloudId,
    };
  }

  /** A conversão em eventos de domínio chega na feature 009. */
  toDomainEvents(_payload: unknown): WebhookEvent[] {
    return [];
  }
}

function rejectionOf(error: unknown): WebhookRejection {
  // JWTExpired é um JWTClaimValidationFailed: confere antes.
  if (error instanceof joseErrors.JWTExpired) return "expired";
  if (error instanceof joseErrors.JWTClaimValidationFailed) return "invalid_claims";
  return "bad_signature";
}

/** `context.cloudId` como string não vazia; qualquer outra forma é nula. */
function cloudIdOf(context: unknown): string | null {
  if (typeof context !== "object" || context === null) return null;
  const cloudId = (context as { cloudId?: unknown }).cloudId;
  return typeof cloudId === "string" && cloudId !== "" ? cloudId : null;
}

function eventType(rawBody: Buffer): string {
  try {
    const body = JSON.parse(rawBody.toString("utf8")) as { webhookEvent?: unknown };
    return typeof body.webhookEvent === "string" ? body.webhookEvent : "unknown";
  } catch {
    return "unknown";
  }
}
