// Regra da empresa: catálogos, ciclo de vida e edição (RF-009; spec 005). Sem I/O, sem fornecedor.
// `rules` guarda o estado atual e `rule_versions` os retratos imutáveis que spec e auditoria citam.
import { DomainError } from "../errors.js";

export const SCOPE_TYPES = ["tenant", "project", "repository"] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

export const RULE_STATUSES = ["suggested", "active", "rejected", "archived"] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];

export const RULE_SEVERITIES = ["blocker", "warning", "info"] as const;
export type RuleSeverity = (typeof RULE_SEVERITIES)[number];

export const RULE_CATEGORIES = [
  "compliance",
  "security",
  "architecture",
  "code",
  "business",
] as const;
export type RuleCategory = (typeof RULE_CATEGORIES)[number];

/** Rótulos de severidade nos textos da interface. */
export const RULE_SEVERITY_LABELS: Readonly<Record<RuleSeverity, string>> = {
  blocker: "Bloqueante",
  warning: "Aviso",
  info: "Informativa",
};

/** Rótulos de categoria nos textos da interface. */
export const RULE_CATEGORY_LABELS: Readonly<Record<RuleCategory, string>> = {
  compliance: "Compliance",
  security: "Segurança",
  architecture: "Arquitetura",
  code: "Código",
  business: "Negócio",
};

export const RULE_DECISION_ACTIONS = ["approve", "reject", "archive"] as const;
export type RuleDecisionAction = (typeof RULE_DECISION_ACTIONS)[number];

/** O que uma versão guarda: muda → versão nova. */
export interface RuleContent {
  title: string;
  description: string;
  category: RuleCategory;
  severity: RuleSeverity;
}

const TRANSITIONS: Readonly<Record<RuleDecisionAction, { from: RuleStatus; to: RuleStatus }>> = {
  approve: { from: "suggested", to: "active" },
  reject: { from: "suggested", to: "rejected" },
  archive: { from: "active", to: "archived" },
};

const DECISION_ERRORS: Readonly<Record<RuleDecisionAction, string>> = {
  approve: "Só regras sugeridas podem ser aprovadas.",
  reject: "Só regras sugeridas podem ser recusadas.",
  archive: "Só regras ativas podem ser arquivadas.",
};

/**
 * Ciclo da regra (specs/glossario.md): `suggested → active | rejected`, `active → archived`. Devolve o novo
 * status; qualquer outra combinação é recusada com `CONFLICT`.
 */
export function decideRule(status: RuleStatus, action: RuleDecisionAction): RuleStatus {
  const transition = TRANSITIONS[action];
  if (status !== transition.from) throw new DomainError("CONFLICT", DECISION_ERRORS[action]);
  return transition.to;
}

/** Status de partida que a ação exige (para a gravação condicional no banco). */
export function ruleDecisionSource(action: RuleDecisionAction): RuleStatus {
  return TRANSITIONS[action].from;
}

/** Só regra ativa é editada: sugerida é aprovada ou recusada como veio; recusada e arquivada não voltam. */
export function canEditRule(status: RuleStatus): boolean {
  return status === "active";
}

const CONTENT_FIELDS = ["title", "description", "category", "severity"] as const;
export type RuleContentField = (typeof CONTENT_FIELDS)[number];

/** Campos que mudaram entre a versão atual e a entrada (nomes, nunca os textos). */
export function ruleContentChanges(current: RuleContent, next: RuleContent): RuleContentField[] {
  return CONTENT_FIELDS.filter((field) => current[field] !== next[field]);
}

/** O conteúdo mudou? Só então a regra ganha versão. */
export function ruleContentChanged(current: RuleContent, next: RuleContent): boolean {
  return ruleContentChanges(current, next).length > 0;
}
