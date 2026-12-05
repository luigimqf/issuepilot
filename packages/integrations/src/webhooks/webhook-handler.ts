// Recebimento de webhooks (ADR-0008). `verify` roda antes de qualquer leitura do banco e não faz chamada de
// rede (HMAC do GitHub, JWT do Jira): os testes usam os handlers reais com segredos de teste.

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

/** Evento do fornecedor já normalizado; a conversão em eventos de domínio chega na 009 e na 014. */
export interface WebhookEvent {
  type: string;
  externalId: string;
  data: Record<string, unknown>;
}

export interface WebhookHandler {
  verify(request: IncomingWebhook): Promise<WebhookVerification>;
  toDomainEvents(payload: unknown): WebhookEvent[];
}
