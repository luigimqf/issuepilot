// Entregas de webhook (idempotência por fornecedor). Fonte: contracts/modelo-de-dados.md › WebhookDelivery.
// Nasce na feature 003, que grava só as entregas processadas (push no branch padrão de repositório vinculado).
import { pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./identity.js";
import { integrationProviderEnum } from "./integrations.js";

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    provider: integrationProviderEnum("provider").notNull(),
    /** GitHub: `X-GitHub-Delivery`; Jira: `X-Atlassian-Webhook-Identifier`. */
    deliveryId: text("delivery_id").notNull(),
    eventType: text("event_type").notNull(),
    /** `received` / `processed` / `ignored` / `failed`. */
    status: text("status").notNull(),
    /** Código do erro, sem dados sensíveis. */
    error: text("error"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => [
    unique("webhook_deliveries_tenant_id_provider_delivery_id_key").on(
      t.tenantId,
      t.provider,
      t.deliveryId,
    ),
  ],
);
