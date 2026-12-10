// Entregas de webhook (idempotência por fornecedor). Toda função recebe a transação de `withTenant`.
import { and, eq, lt, or, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { webhookDeliveries } from "../schema/webhooks.js";

export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

/**
 * Grava a entrega como `received` ou, quando o evento não é tratado, já como `ignored` (feature 009).
 * `null` = entrega repetida (o único `(tenant, provider, delivery_id)`).
 */
export async function insertDelivery(
  tx: Tx,
  values: Pick<WebhookDeliveryRow, "id" | "tenantId" | "provider" | "deliveryId" | "eventType"> & {
    status?: "received" | "ignored";
  },
): Promise<string | null> {
  const status = values.status ?? "received";
  const [row] = await tx
    .insert(webhookDeliveries)
    .values({ ...values, status, processedAt: status === "ignored" ? new Date() : null })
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

/**
 * Reentrega (mesmo `delivery_id`) de uma entrega que não terminou: `failed`, ou `received` desde antes de
 * `staleBefore` (processo interrompido). Volta a linha a `received`, com `received_at` da reentrega, e devolve o
 * id para processar de novo. `null` = entrega já processada, em andamento ou desconhecida. O UPDATE condicional
 * garante que duas reentregas simultâneas não processem a mesma entrega.
 */
export async function claimDeliveryForRetry(
  tx: Tx,
  provider: WebhookDeliveryRow["provider"],
  deliveryId: string,
  staleBefore: Date,
): Promise<string | null> {
  const [row] = await tx
    .update(webhookDeliveries)
    .set({ status: "received", error: null, processedAt: null, receivedAt: sql`now()` })
    .where(
      and(
        eq(webhookDeliveries.provider, provider),
        eq(webhookDeliveries.deliveryId, deliveryId),
        or(
          eq(webhookDeliveries.status, "failed"),
          and(
            eq(webhookDeliveries.status, "received"),
            lt(webhookDeliveries.receivedAt, staleBefore),
          ),
        ),
      ),
    )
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
