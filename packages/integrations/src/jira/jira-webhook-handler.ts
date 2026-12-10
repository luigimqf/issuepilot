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

  /**
   * Feature 009: `jira:issue_updated` com `status` ou `labels` no changelog vira um evento com o id e a chave
   * da tarefa, o status e as labels atuais. O resto (criação, outros campos) fica para a 010. O conteúdo da
   * tarefa é dado e não entra no evento. `occurredAt` é a hora do evento no Jira (`timestamp` do corpo): o
   * status e as labels são o retrato daquele instante, que pode chegar depois de uma mudança mais nova.
   */
  toDomainEvents(payload: unknown): WebhookEvent[] {
    const body = record(payload);
    if (body?.webhookEvent !== "jira:issue_updated") return [];
    const issue = record(body.issue);
    const fields = record(issue?.fields);
    const status = record(fields?.status);
    const items = record(body.changelog)?.items;
    if (!issue || !fields || !status || !Array.isArray(items)) return [];
    const { id, key } = issue;
    const labels = fields.labels;
    if (typeof id !== "string" || typeof key !== "string" || typeof status.id !== "string")
      return [];
    if (!Array.isArray(labels) || labels.some((label) => typeof label !== "string")) return [];
    const timestamp = body.timestamp;
    const occurredAt =
      typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0
        ? new Date(timestamp).toISOString()
        : null;
    const fieldsChanged = new Set(items.map((item) => record(item)?.field));
    const changed = (["status", "labels"] as const).filter((field) => fieldsChanged.has(field));
    if (changed.length === 0) return [];
    return [
      {
        type: changed.includes("status") ? "issue.status_changed" : "issue.labels_changed",
        externalId: id,
        data: {
          key,
          statusId: status.id,
          labels: [...(labels as string[])],
          changed,
          ...(occurredAt ? { occurredAt } : {}),
        },
      },
    ];
  }
}

function rejectionOf(error: unknown): WebhookRejection {
  // JWTExpired é um JWTClaimValidationFailed: confere antes.
  if (error instanceof joseErrors.JWTExpired) return "expired";
  if (error instanceof joseErrors.JWTClaimValidationFailed) return "invalid_claims";
  return "bad_signature";
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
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
