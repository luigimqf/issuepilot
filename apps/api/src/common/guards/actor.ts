import type { AppendEventInput } from "@issue-pilot/db";
import type { UserAuth } from "./auth.types.js";

export type EventActor = Pick<AppendEventInput, "actorType" | "actorId" | "onBehalfOfUserId">;

/**
 * Ator do evento de auditoria: o usuário da credencial ou, em chamada feita por um agente do plugin
 * (header `X-Issue-Pilot-Agent`), o agente em nome do dev (contracts/modelo-de-dados.md › DomainEvent).
 */
export function actorOf(auth: UserAuth): EventActor {
  return auth.agent
    ? { actorType: "agent", actorId: auth.agent, onBehalfOfUserId: auth.userId }
    : { actorType: "user", actorId: auth.userId };
}
