// Quem vê o quê na trilha de auditoria (feature 015, ADR-0019). Puro: sai das permissões efetivas. O
// repositório aplica a mesma regra em SQL (`eventsRepo.listAuditEvents`); `canSeeAuditEvent` é a regra por
// extenso, para um evento só.
import type { EffectivePermission } from "../identity/permissions.js";
import {
  PROJECT_PAYLOAD_EVENT_TYPES,
  RULE_EVENT_TYPES,
  TENANT_ONLY_EVENT_TYPES,
} from "./catalog.js";

/**
 * `all`: `audit.read` no tenant inteiro, todos os eventos. `projects`: `audit.read` só nesses projetos — os
 * eventos deles (coluna `project_id`; nos tipos de `PROJECT_PAYLOAD_EVENT_TYPES` gravados antes da 015,
 * `payload.projectId`) e os eventos de regra sem projeto. Os tipos de `TENANT_ONLY_EVENT_TYPES` (papel
 * atribuído ou removido) nunca, mesmo com `project_id`.
 */
export type AuditVisibility = { kind: "all" } | { kind: "projects"; projectIds: readonly string[] };

/** Nulo para quem não tem `audit.read` em lugar nenhum. */
export function auditVisibility(
  permissions: readonly EffectivePermission[],
): AuditVisibility | null {
  const granted = permissions.filter((p) => p.permission === "audit.read");
  if (granted.length === 0) return null;
  if (granted.some((p) => p.projectId === null)) return { kind: "all" };
  return { kind: "projects", projectIds: [...new Set(granted.map((p) => p.projectId!))].sort() };
}

const includes = (types: readonly string[], type: string) => types.includes(type);

export function canSeeAuditEvent(
  visibility: AuditVisibility,
  event: { eventType: string; projectId: string | null; payload: Record<string, unknown> },
): boolean {
  if (visibility.kind === "all") return true;
  if (includes(TENANT_ONLY_EVENT_TYPES, event.eventType)) return false;
  if (event.projectId !== null) return visibility.projectIds.includes(event.projectId);
  if (includes(RULE_EVENT_TYPES, event.eventType)) return true;
  const fromPayload = event.payload.projectId;
  return (
    includes(PROJECT_PAYLOAD_EVENT_TYPES, event.eventType) &&
    typeof fromPayload === "string" &&
    visibility.projectIds.includes(fromPayload)
  );
}
