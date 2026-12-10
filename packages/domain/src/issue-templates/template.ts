// Template de tarefa: formulário por tipo que o PO segue no issue tracker (RF-008; spec 004).
// No MVP o template chega ao Jira como seções `## <rótulo>` na descrição. Sem I/O, sem fornecedor.

export const ISSUE_TYPES = ["feature", "bug", "chore", "spike"] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

/** Nome do tipo nos textos da interface. */
export const ISSUE_TYPE_LABELS: Readonly<Record<IssueType, string>> = {
  feature: "Feature",
  bug: "Bug",
  chore: "Chore",
  spike: "Spike",
};

export interface TemplateField {
  key: string;
  label: string;
  required: boolean;
  help?: string | null;
  example?: string | null;
}

/**
 * Rótulo como a leitura das seções da descrição o compara (`missingMarkdownSections`, em
 * packages/integrations): sem os espaços das pontas e sem diferenciar maiúsculas nem acentos ("Criterios de
 * aceite" e "Critérios de aceite" são a mesma seção; feature 010).
 */
export function normalizeFieldLabel(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

export type TemplateFieldProblem = "no_fields" | "duplicate_key" | "duplicate_label";

export interface TemplateFieldIssue {
  problem: TemplateFieldProblem;
  /** Índice do campo que repete; nulo quando o problema é do template inteiro. */
  index: number | null;
}

/** Regras do template: ao menos um campo, chave única e rótulo único (dois rótulos iguais virariam a mesma seção). */
export function validateIssueTemplateFields(
  fields: readonly TemplateField[],
): TemplateFieldIssue[] {
  if (fields.length === 0) return [{ problem: "no_fields", index: null }];
  const issues: TemplateFieldIssue[] = [];
  const keys = new Set<string>();
  const labels = new Set<string>();
  fields.forEach((field, index) => {
    if (keys.has(field.key)) issues.push({ problem: "duplicate_key", index });
    keys.add(field.key);
    const label = normalizeFieldLabel(field.label);
    if (labels.has(label)) issues.push({ problem: "duplicate_label", index });
    labels.add(label);
  });
  return issues;
}

const sameField = (a: TemplateField, b: TemplateField) =>
  a.key === b.key &&
  a.label === b.label &&
  a.required === b.required &&
  (a.help ?? null) === (b.help ?? null) &&
  (a.example ?? null) === (b.example ?? null);

/** Os campos mudaram (conteúdo, ordem ou quantidade)? Só então a versão do template sobe. */
export function issueTemplateFieldsChanged(
  current: readonly TemplateField[],
  next: readonly TemplateField[],
): boolean {
  return current.length !== next.length || current.some((field, i) => !sameField(field, next[i]!));
}

/**
 * Template efetivo de cada tipo para um projeto: a sobreposição do projeto ou, sem ela, o padrão do
 * tenant. Tipo sem nenhum dos dois fica de fora. Ordem: a dos tipos de tarefa.
 */
export function resolveEffectiveTemplates<T extends { issueType: IssueType }>(
  tenantDefaults: readonly T[],
  projectOverrides: readonly T[] = [],
): T[] {
  const byType = new Map<IssueType, T>();
  for (const template of tenantDefaults) byType.set(template.issueType, template);
  for (const template of projectOverrides) byType.set(template.issueType, template);
  return ISSUE_TYPES.flatMap((type) => {
    const template = byType.get(type);
    return template ? [template] : [];
  });
}

export type IssueTemplateEventType =
  "issue_template.created" | "issue_template.updated" | "issue_template.deleted";

/** Payload dos eventos de template: identifica o template sem levar rótulos, ajudas ou exemplos. */
export function issueTemplateEventPayload(template: {
  id: string;
  issueType: IssueType;
  projectId: string | null;
  version: number;
  fields: readonly TemplateField[];
}): Record<string, unknown> {
  return {
    templateId: template.id,
    issueType: template.issueType,
    scope: template.projectId ? "project" : "tenant",
    version: template.version,
    fieldCount: template.fields.length,
    requiredCount: template.fields.filter((field) => field.required).length,
  };
}
