import type { Tx } from "./client.js";
import type { EventType } from "./event-types.js";
import { domainEvents } from "./schema/events.js";

/** Evento a gravar (mesma forma de `NewDomainEvent` de packages/domain). */
export interface AppendEventInput {
  tenantId: string;
  /** Um dos tipos do catálogo (`EVENT_TYPES`): tipo novo sem rótulo na auditoria não compila. */
  eventType: EventType;
  actorType: "user" | "agent" | "system" | "webhook";
  actorId: string | null;
  onBehalfOfUserId?: string | null;
  projectId?: string | null;
  issueId?: string | null;
  fromState?: (typeof domainEvents.$inferInsert)["fromState"];
  toState?: (typeof domainEvents.$inferInsert)["toState"];
  specVersion?: number | null;
  ruleVersionIds?: string[] | null;
  payload: Record<string, unknown>;
}

/**
 * Grava um DomainEvent na transação corrente (append-only). Chame dentro da mesma transação
 * da mudança que o evento descreve. Devolve o id do evento.
 */
export async function appendEvent(tx: Tx, event: AppendEventInput): Promise<string> {
  const [row] = await tx
    .insert(domainEvents)
    .values({
      tenantId: event.tenantId,
      eventType: event.eventType,
      actorType: event.actorType,
      actorId: event.actorId,
      onBehalfOfUserId: event.onBehalfOfUserId ?? null,
      projectId: event.projectId ?? null,
      issueId: event.issueId ?? null,
      fromState: event.fromState ?? null,
      toState: event.toState ?? null,
      specVersion: event.specVersion ?? null,
      ruleVersionIds: event.ruleVersionIds ?? null,
      payload: event.payload,
    })
    .returning({ id: domainEvents.id });
  return String(row!.id);
}
