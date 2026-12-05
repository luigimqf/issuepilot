// Webhooks do GitHub App (ADR-0008): HMAC SHA-256 do corpo cru com o segredo do app, em `X-Hub-Signature-256`.
// Comparação em tempo constante. A verificação não faz rede e roda antes do banco.
// https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  IncomingWebhook,
  WebhookEvent,
  WebhookHandler,
  WebhookVerification,
} from "../webhooks/webhook-handler.js";

const SIGNATURE = /^sha256=([0-9a-f]{64})$/;

export class GithubWebhookHandler implements WebhookHandler {
  constructor(private readonly secret: string) {
    if (!secret) throw new Error("GITHUB_APP_WEBHOOK_SECRET não definido.");
  }

  async verify(request: IncomingWebhook): Promise<WebhookVerification> {
    const match = SIGNATURE.exec(request.headers["x-hub-signature-256"] ?? "");
    if (!match) return { valid: false, reason: "missing_signature" };
    const expected = createHmac("sha256", this.secret).update(request.rawBody).digest();
    if (!timingSafeEqual(expected, Buffer.from(match[1]!, "hex"))) {
      return { valid: false, reason: "bad_signature" };
    }
    const deliveryId = request.headers["x-github-delivery"];
    if (!deliveryId) return { valid: false, reason: "missing_delivery_id" };
    return { valid: true, deliveryId, eventType: request.headers["x-github-event"] ?? "unknown" };
  }

  /** A conversão em eventos de domínio chega nas features 009 e 014. */
  toDomainEvents(_payload: unknown): WebhookEvent[] {
    return [];
  }
}
