// Eventos de domínio das regras (contracts/modelo-de-dados.md › DomainEvent; spec 005).
import type { RuleCategory, RuleSeverity, RuleStatus, ScopeType } from "./rule.js";

export type RuleEventType =
  "rule.version_created" | "rule.approved" | "rule.rejected" | "rule.archived";

/**
 * Payload dos eventos de regra: identifica a regra, a versão e o escopo, sem o título nem a descrição
 * (conteúdo do tenant não vai para o evento). `extra` leva dados do evento (campos alterados, motivo).
 */
export function ruleEventPayload(
  rule: {
    id: string;
    scopeType: ScopeType;
    scopeId: string | null;
    status: RuleStatus;
    currentVersion: number;
    currentVersionId: string;
    category: RuleCategory;
    severity: RuleSeverity;
  },
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ruleId: rule.id,
    ruleVersionId: rule.currentVersionId,
    version: rule.currentVersion,
    status: rule.status,
    scopeType: rule.scopeType,
    scopeId: rule.scopeId,
    category: rule.category,
    severity: rule.severity,
    ...extra,
  };
}
