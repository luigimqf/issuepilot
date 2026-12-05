// Entregas de webhook (idempotência por fornecedor). Toda função recebe a transação de `withTenant`.
import { and, eq } from "drizzle-orm";
import type { Tx } from "../client.js";
import { webhookDeliveries } from "../schema/webhooks.js";

export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

/** Grava a entrega como `received`. `null` = entrega repetida (o único `(tenant, provider, delivery_id)`). */
export async function insertDelivery(
  tx: Tx,
  values: Pick<WebhookDeliveryRow, "id" | "tenantId" | "provider" | "deliveryId" | "eventType">,
): Promise<string | null> {
  const [row] = await tx
    .insert(webhookDeliveries)
    .values({ ...values, status: "received" })
    .onConflictDoNothing({
      target: [
        webhookDeliveries.tenantId,
        webhookDeliveries.provider,
        webhookDeliveries.deliveryId,
      ],
    })
    .returning({ id: webhookDeliveries.id });
  return row?.id ?? null;
}

export async function finishDelivery(
  tx: Tx,
  id: string,
  result: { status: "processed" | "ignored" | "failed"; error?: string | null },
): Promise<void> {
  await tx
    .update(webhookDeliveries)
    .set({ status: result.status, error: result.error ?? null, processedAt: new Date() })
    .where(eq(webhookDeliveries.id, id));
}

export async function findDelivery(
  tx: Tx,
  provider: WebhookDeliveryRow["provider"],
  deliveryId: string,
): Promise<WebhookDeliveryRow | null> {
  const [row] = await tx
    .select()
    .from(webhookDeliveries)
    .where(
      and(eq(webhookDeliveries.provider, provider), eq(webhookDeliveries.deliveryId, deliveryId)),
    );
  return row ?? null;
}
