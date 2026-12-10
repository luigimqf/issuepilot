// Recebimento de webhooks (ADR-0008). `verify` roda antes de qualquer leitura do banco e não faz chamada de
// rede (HMAC do GitHub, JWT do Jira): os testes usam os handlers reais com segredos de teste.

/**
 * Label do tracker que faz a tarefa entrar na pipeline (feature 010). É a mesma de `OPT_IN_LABEL` do domínio
 * (este pacote não o importa; a API confere a paridade em `catalog-parity.test.ts`).
 */
export const TRACKER_OPT_IN_LABEL = "issue-pilot";

export interface IncomingWebhook {
  /** Cabeçalhos com nomes em minúsculas. */
  headers: Record<string, string | undefined>;
  /** Corpo cru, exatamente como chegou (a assinatura é sobre os bytes). */
  rawBody: Buffer;
}

export type WebhookRejection =
  "missing_signature" | "bad_signature" | "expired" | "invalid_claims" | "missing_delivery_id";

export type WebhookVerification =
  | {
      valid: true;
      deliveryId: string;
      eventType: string;
      /**
       * Conta do fornecedor que assinou a entrega, para comparar com o `external_account_id` da integração
       * (Jira: o `cloudId` do site; GitHub: não preenche, o tenant vem da instalação).
       */
      externalAccountId?: string;
    }
  | { valid: false; reason: WebhookRejection };

/**
 * Evento do fornecedor já normalizado: só ids e os campos que o Issue-Pilot usa, nunca o conteúdo da tarefa.
 * Feature 009: `issue.status_changed`/`issue.labels_changed` (Jira) e `installation.deleted` (GitHub).
 * Feature 010: `issue.created` e `issue.updated` (Jira), só com a chave e os nomes dos campos alterados. Os
 * eventos de PR chegam na 014.
 */
export interface WebhookEvent {
  type: string;
  externalId: string;
  data: Record<string, unknown>;
}

export interface WebhookHandler {
  verify(request: IncomingWebhook): Promise<WebhookVerification>;
  /** `eventType` é o tipo já verificado (GitHub: o header `X-GitHub-Event`; no Jira vem no corpo). */
  toDomainEvents(payload: unknown, eventType?: string): WebhookEvent[];
}
