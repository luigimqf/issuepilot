// Leitura de eventos de domínio do tenant corrente (auditoria; tela na feature 015).
import { asc, eq } from "drizzle-orm";
import type { Tx } from "../client.js";
import { domainEvents } from "../schema/events.js";

export type DomainEventRow = typeof domainEvents.$inferSelect;

export async function listEventsByType(tx: Tx, eventType: string): Promise<DomainEventRow[]> {
  return tx
    .select()
    .from(domainEvents)
    .where(eq(domainEvents.eventType, eventType))
    .orderBy(asc(domainEvents.id));
}
