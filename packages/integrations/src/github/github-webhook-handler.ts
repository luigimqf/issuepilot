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

  /**
   * Feature 009: `installation` com a ação `deleted` (o app foi desinstalado). Feature 014: o PR fechado (com
   * ou sem merge) ou reaberto e a revisão enviada (aprovação ou mudanças pedidas), só com ids, o login do
   * revisor e o link: nunca o título, a descrição nem o texto da revisão. O push é tratado direto pela API
   * (feature 003).
   */
  toDomainEvents(payload: unknown, eventType?: string): WebhookEvent[] {
    if (typeof payload !== "object" || payload === null) return [];
    if (eventType === "pull_request") return pullRequestEvents(payload as Record<string, unknown>);
    if (eventType === "pull_request_review")
      return reviewEvents(payload as Record<string, unknown>);
    if (eventType !== "installation") return [];
    const { action, installation } = payload as { action?: unknown; installation?: unknown };
    const id = (installation as { id?: unknown } | null | undefined)?.id;
    if (action !== "deleted" || (typeof id !== "number" && typeof id !== "string")) return [];
    return [{ type: "installation.deleted", externalId: String(id), data: {} }];
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Repositório e número do PR de uma entrega; nulo fora do formato. */
function pullRequestOf(
  payload: Record<string, unknown>,
): { repository: string; number: number } | null {
  const { repository, pull_request: pr } = payload;
  if (!isRecord(repository) || !isRecord(pr)) return null;
  const id = repository.id;
  if (typeof id !== "number" && typeof id !== "string") return null;
  if (typeof pr.number !== "number" || !Number.isInteger(pr.number) || pr.number < 1) return null;
  return { repository: String(id), number: pr.number };
}

function pullRequestEvents(payload: Record<string, unknown>): WebhookEvent[] {
  const target = pullRequestOf(payload);
  if (!target) return [];
  const pr = payload.pull_request as Record<string, unknown>;
  const event = (type: string, data: Record<string, unknown> = {}): WebhookEvent[] => [
    { type, externalId: target.repository, data: { number: target.number, ...data } },
  ];
  if (payload.action === "closed") {
    return event(pr.merged === true ? "pull_request.merged" : "pull_request.closed");
  }
  if (payload.action === "reopened")
    return event("pull_request.reopened", { draft: pr.draft === true });
  return [];
}

const REVIEW_EVENTS: Record<string, string> = {
  approved: "pull_request.review_approved",
  changes_requested: "pull_request.changes_requested",
};

/** Login do GitHub: letras, números e hífen; `_` nas contas gerenciadas e `[bot]` nos apps. */
export const REVIEWER_LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}(\[bot\])?$/;

function reviewEvents(payload: Record<string, unknown>): WebhookEvent[] {
  const target = pullRequestOf(payload);
  const { review } = payload;
  if (!target || payload.action !== "submitted" || !isRecord(review)) return [];
  const type =
    typeof review.state === "string" ? REVIEW_EVENTS[review.state.toLowerCase()] : undefined;
  const id = review.id;
  const login = isRecord(review.user) ? review.user.login : undefined;
  const url = review.html_url;
  if (!type || (typeof id !== "number" && typeof id !== "string")) return [];
  // O login aparece nos avisos do status e nos eventos: só o formato de um login do GitHub entra.
  if (typeof login !== "string" || !REVIEWER_LOGIN.test(login)) return [];
  // O link vai para o aviso do status: só um endereço https entra.
  if (typeof url !== "string" || !/^https:\/\/\S+$/.test(url)) return [];
  return [
    {
      type,
      externalId: target.repository,
      data: { number: target.number, reviewId: String(id), reviewerLogin: login, reviewUrl: url },
    },
  ];
}
