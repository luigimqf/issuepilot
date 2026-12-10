// Webhooks do Jira para apps OAuth 2.0 (ADR-0008): o Jira assina cada entrega com um JWT HS256 no cabeçalho
// `Authorization`, usando o client secret do app. A verificação não faz rede e roda antes do banco.
// Claims de uma entrega real (Registro da T27 da 002): `iss` = client id do app e `context.cloudId` = site
// que entregou. Os dois são exigidos; o `cloudId` volta na verificação para a 009 comparar com o site da
// integração da rota (webhook órfão de um site anterior entrega com JWT válido).
import { errors as joseErrors, jwtVerify } from "jose";
import {
  TRACKER_OPT_IN_LABEL,
  type IncomingWebhook,
  type WebhookEvent,
  type WebhookHandler,
  type WebhookRejection,
  type WebhookVerification,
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
   * Eventos normalizados de uma entrega. O conteúdo da tarefa é dado e nunca entra no evento: só ids, o
   * status, as labels e os nomes dos campos alterados.
   * - Feature 009: `jira:issue_updated` com `status` ou `labels` no changelog vira `issue.status_changed`
   *   ou `issue.labels_changed`, com o status e as labels do momento. `occurredAt` é a hora do evento no
   *   Jira (`timestamp` do corpo): o retrato pode chegar depois de uma mudança mais nova.
   * - Feature 010: `jira:issue_created` vira `issue.created`; `jira:issue_updated` que mexe em título,
   *   descrição, tipo, prioridade ou responsável, ou que põe ou tira a label de opt-in, vira `issue.updated`.
   *   Quem trata esses dois relê a tarefa no Jira. Mudança só de status ou de outras labels (é o que a nossa
   *   própria sincronização gera) não dispara a entrada.
   */
  toDomainEvents(payload: unknown): WebhookEvent[] {
    const body = record(payload);
    const issue = record(body?.issue);
    if (!body || !issue) return [];
    const { id, key } = issue;
    if (typeof id !== "string" || typeof key !== "string") return [];
    const timestamp = body.timestamp;
    const occurredAt =
      typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0
        ? { occurredAt: new Date(timestamp).toISOString() }
        : {};

    if (body.webhookEvent === "jira:issue_created") {
      return [{ type: "issue.created", externalId: id, data: { key, ...occurredAt } }];
    }
    if (body.webhookEvent !== "jira:issue_updated") return [];
    const rawItems = record(body.changelog)?.items;
    if (!Array.isArray(rawItems)) return [];
    const items = rawItems.map(record).filter((item) => item !== null);
    const fieldsChanged = new Set(items.map((item) => item.field));
    const events: WebhookEvent[] = [];

    const fields = record(issue.fields);
    const status = record(fields?.status);
    const labels = fields?.labels;
    const changed = (["status", "labels"] as const).filter((field) => fieldsChanged.has(field));
    if (
      changed.length > 0 &&
      typeof status?.id === "string" &&
      Array.isArray(labels) &&
      labels.every((label) => typeof label === "string")
    ) {
      events.push({
        type: changed.includes("status") ? "issue.status_changed" : "issue.labels_changed",
        externalId: id,
        data: {
          key,
          statusId: status.id,
          labels: [...(labels as string[])],
          changed,
          ...occurredAt,
        },
      });
    }

    const optIn = optInLabelChange(items);
    const edited: string[] = INTAKE_FIELDS.filter((field) => fieldsChanged.has(field));
    if (optIn) edited.push("labels");
    if (edited.length > 0) {
      events.push({
        type: "issue.updated",
        externalId: id,
        data: {
          key,
          changed: edited,
          ...(optIn === "added" ? { optInLabelAdded: true } : {}),
          ...(optIn === "removed" ? { optInLabelRemoved: true } : {}),
          ...occurredAt,
        },
      });
    }
    return events;
  }
}

/** Campos do changelog do Jira cuja edição interessa à entrada na pipeline (feature 010). */
const INTAKE_FIELDS = ["summary", "description", "issuetype", "priority", "assignee"] as const;

/**
 * A label de opt-in entrou ou saiu nesta edição? O changelog de `labels` traz as listas de antes e de depois
 * em `fromString`/`toString`, separadas por espaço. Tarefa sem nenhuma label antes (ou depois) pode vir com o
 * lado nulo ou ausente: vale como lista vazia. Sem nenhum dos dois lados, não dá para saber (nulo).
 */
function optInLabelChange(items: Array<Record<string, unknown>>): "added" | "removed" | null {
  for (const item of items) {
    if (item.field !== "labels") continue;
    // `toString` também é um método de todo objeto: só vale o campo que veio no corpo.
    const from = labelList(Object.hasOwn(item, "fromString") ? item.fromString : null);
    const to = labelList(Object.hasOwn(item, "toString") ? item.toString : null);
    if (from === undefined || to === undefined || (from === null && to === null)) continue;
    const before = (from ?? []).includes(TRACKER_OPT_IN_LABEL);
    const after = (to ?? []).includes(TRACKER_OPT_IN_LABEL);
    if (before !== after) return after ? "added" : "removed";
  }
  return null;
}

/** Lista de labels de um lado do changelog: nulo se o lado não veio; `undefined` se veio fora do formato. */
function labelList(value: unknown): string[] | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;
  return value.split(/\s+/).filter((label) => label !== "");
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
