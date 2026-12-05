// Montagem de JQL. Valores do usuário sempre passam por `jqlValue` (aspas e escape): nunca concatenar texto cru.

const BARE_PROJECT_KEY = /^[A-Z][A-Z0-9_]*$/;

/** Valor JQL entre aspas, com `\` e `"` escapados. */
export function jqlValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Chave de projeto do Jira sem aspas quando é uma chave válida (`PAG`), entre aspas no resto. */
const projectKey = (key: string) => (BARE_PROJECT_KEY.test(key) ? key : jqlValue(key));

/** Filtro do webhook (ADR-0008): `project IN (PAG, CRM)`, na ordem recebida. */
export function jiraProjectFilter(projectKeys: string[]): string {
  if (projectKeys.length === 0) throw new Error("Sem projetos não há filtro de webhook.");
  return `project IN (${projectKeys.map(projectKey).join(", ")})`;
}

export function assignedIssuesJql(
  accountId: string,
  filters: { projectKeys?: string[]; labels?: string[]; statusIds?: string[] },
): string {
  const clauses = [`assignee = ${jqlValue(accountId)}`];
  if (filters.projectKeys?.length) {
    clauses.push(`project IN (${filters.projectKeys.map(projectKey).join(", ")})`);
  }
  for (const label of filters.labels ?? []) clauses.push(`labels = ${jqlValue(label)}`);
  if (filters.statusIds?.length) {
    clauses.push(
      `status IN (${filters.statusIds.map((id) => (/^\d+$/.test(id) ? id : jqlValue(id))).join(", ")})`,
    );
  }
  return `${clauses.join(" AND ")} ORDER BY updated DESC`;
}
