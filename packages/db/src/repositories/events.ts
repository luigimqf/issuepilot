// Leitura de eventos de domínio do tenant corrente (auditoria; tela na feature 015).
import { and, asc, eq, sql } from "drizzle-orm";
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

/**
 * Já existe `issue.intake_skipped` para esta tarefa do tracker? (feature 010: o comentário de tipo não
 * suportado é feito uma vez só, e a tarefa não tem linha em `issues` para guardar isso.)
 */
export async function hasIntakeSkipped(
  tx: Tx,
  provider: string,
  externalId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: domainEvents.id })
    .from(domainEvents)
    .where(
      and(
        eq(domainEvents.eventType, "issue.intake_skipped"),
        sql`${domainEvents.payload}->>'provider' = ${provider}`,
        sql`${domainEvents.payload}->>'externalId' = ${externalId}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}
