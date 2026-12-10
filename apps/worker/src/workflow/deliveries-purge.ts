// Job `webhooks.deliveries.purge` (feature 009; diário, 05:00 UTC): retenção de 30 dias de
// `webhook_deliveries` (contracts/modelo-de-dados.md › WebhookDelivery). A função SECURITY DEFINER apaga as
// entregas antigas de todos os tenants e devolve a contagem.
import type { DbClient } from "@issue-pilot/db";
import { WEBHOOK_DELIVERY_RETENTION_MS } from "@issue-pilot/domain";

export interface DeliveriesPurgeDeps {
  db: Pick<DbClient, "purgeWebhookDeliveries">;
  now?: () => Date;
}

export async function purgeWebhookDeliveries(
  deps: DeliveriesPurgeDeps,
): Promise<{ deleted: number }> {
  const now = deps.now ?? (() => new Date());
  const before = new Date(now().getTime() - WEBHOOK_DELIVERY_RETENTION_MS);
  return { deleted: await deps.db.purgeWebhookDeliveries(before) };
}
