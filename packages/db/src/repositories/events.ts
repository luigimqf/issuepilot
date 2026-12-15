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
 * A tarefa já tem um evento deste tipo gravado para esta entrega do webhook (`payload.deliveryId`)? Feature
 * 010: a entrega processada de novo depois de uma falha não repete `issue.opt_in_label_removed`.
 */
export async function hasIssueEventForDelivery(
  tx: Tx,
  input: { issueId: string; eventType: string; deliveryId: string },
): Promise<boolean> {
  const [row] = await tx
    .select({ id: domainEvents.id })
    .from(domainEvents)
    .where(
      and(
        eq(domainEvents.issueId, input.issueId),
        eq(domainEvents.eventType, input.eventType),
        sql`${domainEvents.payload}->>'deliveryId' = ${input.deliveryId}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * O pedido deste comentário foi gravado (`issue.comment_requested` com o `commentId`)? Feature 012: o job do
 * comentário entra na fila antes do commit, e o worker só publica o que a transação confirmou.
 */
export async function hasCommentRequested(
  tx: Tx,
  input: { issueId: string; commentId: string },
): Promise<boolean> {
  const [row] = await tx
    .select({ id: domainEvents.id })
    .from(domainEvents)
    .where(
      and(
        eq(domainEvents.issueId, input.issueId),
        eq(domainEvents.eventType, "issue.comment_requested"),
        sql`${domainEvents.payload}->>'commentId' = ${input.commentId}`,
      ),
    )
    .limit(1);
  return row !== undefined;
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
