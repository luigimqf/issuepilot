// Mapeamento de status: cada estado da pipeline ligado a um status e/ou labels do issue tracker.
// Padrão do tenant + sobreposição por projeto (specs/features/002-integracoes/spec.md). Sem fornecedor.

export const ISSUE_STATES = [
  "needs_info",
  "ready",
  "spec_generating",
  "spec_review",
  "spec_approved",
  "implementing",
  "quality_check",
  "impl_review",
  "pr_draft",
  "in_code_review",
  "done",
  "escalated",
] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

/** Nomes pt-BR dos estados (spec 002 › Textos da interface). */
export const ISSUE_STATE_LABELS: Record<IssueState, string> = {
  needs_info: "Aguardando PO",
  ready: "Pronta",
  spec_generating: "Gerando spec",
  spec_review: "Revisão do plano",
  spec_approved: "Plano aprovado",
  implementing: "Implementando",
  quality_check: "Verificando qualidade",
  impl_review: "Revisão da implementação",
  pr_draft: "PR em rascunho",
  in_code_review: "Em code review",
  done: "Concluída",
  escalated: "Escalada",
};

/** "nome pt-BR (técnico)", ex. "Revisão do plano (spec_review)". */
export function issueStateDisplayName(state: IssueState): string {
  return `${ISSUE_STATE_LABELS[state]} (${state})`;
}

export interface StatusMappingEntry {
  state: IssueState;
  /** Id do status no issue tracker; nulo = só labels. */
  externalStatus: string | null;
  externalStatusName: string | null;
  labels: string[];
}

export type StatusMappingSource = "tenant" | "project";

export interface EffectiveStatusMapping extends StatusMappingEntry {
  source: StatusMappingSource;
}

/**
 * Mapeamento efetivo: para cada estado, a sobreposição do projeto ou, sem ela, o padrão do tenant.
 * Estados sem nenhum dos dois ficam de fora. Ordem: a dos estados da pipeline.
 */
export function resolveEffectiveMapping(
  tenantDefaults: StatusMappingEntry[],
  projectOverrides: StatusMappingEntry[] = [],
): EffectiveStatusMapping[] {
  const byState = new Map<IssueState, EffectiveStatusMapping>();
  for (const entry of tenantDefaults) byState.set(entry.state, { ...entry, source: "tenant" });
  for (const entry of projectOverrides) byState.set(entry.state, { ...entry, source: "project" });
  return ISSUE_STATES.flatMap((state) => {
    const entry = byState.get(state);
    return entry ? [entry] : [];
  });
}

export const LABEL_MAX_LENGTH = 100;
export const MAX_LABELS_PER_STATE = 20;

/** Labels sem espaços nas pontas, sem vazias e sem repetição (a ordem informada é mantida). */
export function normalizeLabels(labels: string[]): string[] {
  return [...new Set(labels.map((label) => label.trim()).filter((label) => label !== ""))];
}

export type StatusMappingProblem =
  | "missing_status_and_label"
  | "invalid_label"
  | "too_many_labels"
  | "duplicate_state"
  | "incomplete_tenant_mapping";

export interface StatusMappingIssue {
  /** Posição do item com problema; nula quando o problema é do conjunto (estados faltando). */
  index: number | null;
  problem: StatusMappingProblem;
}

export type StatusMappingScope = "tenant" | "project";

/**
 * Regras de negócio do mapeamento: cada estado com status ou ao menos uma label; label sem espaço
 * (o Jira não aceita) e com até 100 caracteres, no máximo 20 por estado; um estado por escopo. O padrão
 * do tenant precisa dos 12 estados (o projeto guarda só os que sobrepõe). Espera labels já normalizadas.
 */
export function validateStatusMappings(
  entries: StatusMappingEntry[],
  scope: StatusMappingScope,
): StatusMappingIssue[] {
  const issues: StatusMappingIssue[] = [];
  const seen = new Set<IssueState>();
  entries.forEach((entry, index) => {
    if (seen.has(entry.state)) issues.push({ index, problem: "duplicate_state" });
    seen.add(entry.state);
    const hasStatus = (entry.externalStatus ?? "").trim() !== "";
    if (!hasStatus && entry.labels.length === 0)
      issues.push({ index, problem: "missing_status_and_label" });
    if (entry.labels.some((label) => /\s/.test(label) || label.length > LABEL_MAX_LENGTH)) {
      issues.push({ index, problem: "invalid_label" });
    }
    if (entry.labels.length > MAX_LABELS_PER_STATE)
      issues.push({ index, problem: "too_many_labels" });
  });
  if (scope === "tenant" && ISSUE_STATES.some((state) => !seen.has(state))) {
    issues.push({ index: null, problem: "incomplete_tenant_mapping" });
  }
  return issues;
}

/** Label do seed do mapeamento padrão para um estado (`ip:<estado>`). */
export function seedStatusLabel(state: IssueState): string {
  return `ip:${state}`;
}

/**
 * Linhas de um escopo sem os status do issue tracker, com as labels mantidas (troca de site do Jira: os ids de
 * status eram do site anterior). No padrão do tenant, o estado que ficaria sem label recebe a label do seed;
 * no projeto, a linha que ficaria sem label sai (o estado herda do padrão). O resultado é um mapeamento válido.
 */
export function clearExternalStatuses(
  entries: StatusMappingEntry[],
  scope: StatusMappingScope,
): StatusMappingEntry[] {
  return entries.flatMap((entry) => {
    if (entry.labels.length === 0 && scope === "project") return [];
    const labels = entry.labels.length > 0 ? [...entry.labels] : [seedStatusLabel(entry.state)];
    return [{ state: entry.state, externalStatus: null, externalStatusName: null, labels }];
  });
}
