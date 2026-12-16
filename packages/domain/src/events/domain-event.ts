// Eventos de domínio (contracts/modelo-de-dados.md › DomainEvent). Gravados append-only, na mesma
// transação da mudança que descrevem. O payload nunca leva dados sensíveis (tokens, segredos).

import type { CliTokenEventType } from "../identity/cli-tokens.js";
import type { IssueTemplateEventType } from "../issue-templates/template.js";
import type { KnowledgeEventType } from "../knowledge/events.js";
import type { ProfileEventType, RepositoryProfileEventType } from "../profiles/profile.js";
import type { ProjectEventType } from "../projects/project.js";
import type { RuleEventType } from "../rules/events.js";
import type { WorkflowEventType } from "../workflow/events.js";

export type ActorType = "user" | "agent" | "system" | "webhook";

/** Tipos de evento da feature 001. Features seguintes acrescentam os seus. */
export type IdentityEventType =
  | "tenant.created"
  | "tenant.status_changed"
  | "tenant.settings_updated"
  | "role.assigned"
  | "role.unassigned"
  | "invitation.created"
  | "invitation.revoked"
  | "invitation.accepted"
  | "user.deactivated"
  | "user.reactivated"
  // Feature 016 (ADR-0016). O antigo `user.issue_tracker_account_updated` (o Admin informava a conta) só existe
  // no histórico.
  | "user.issue_tracker_account_linked"
  | "user.issue_tracker_account_unlinked";

/** Tipos de evento da feature 002 (integrações e mapeamento de status). */
export type IntegrationEventType =
  | "integration.connected"
  | "integration.disconnected"
  | "integration.status_changed"
  | "status_mapping.updated";

export interface NewDomainEvent {
  tenantId: string;
  eventType:
    | IdentityEventType
    | IntegrationEventType
    | ProjectEventType
    | ProfileEventType
    | RepositoryProfileEventType
    | IssueTemplateEventType
    | RuleEventType
    | KnowledgeEventType
    | CliTokenEventType
    | WorkflowEventType
    | (string & {});
  actorType: ActorType;
  /** `users.id`, nome do agente ou do provedor; nulo para o Platform Admin/sistema. */
  actorId: string | null;
  onBehalfOfUserId?: string | null;
  projectId?: string | null;
  issueId?: string | null;
  /** Versões de regra citadas pelo evento (`rule_version_ids`). */
  ruleVersionIds?: string[] | null;
  payload: Record<string, unknown>;
}
