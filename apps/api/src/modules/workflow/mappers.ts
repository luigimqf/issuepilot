import type { Issue, User } from "@issue-pilot/contracts";
import type { IssueRow } from "@issue-pilot/db";

/**
 * Linha de `issues` → `Issue` do contrato. O responsável vem já lido por quem chama (nulo sem responsável),
 * para a listagem ler todos de uma vez.
 */
export function toIssue(row: IssueRow, assignee: User | null): Issue {
  return {
    id: row.id,
    key: row.externalKey,
    projectId: row.projectId,
    title: row.title,
    type: row.issueType,
    priority: row.priority,
    state: row.state,
    stateChangedAt: row.stateChangedAt.toISOString(),
    assignee,
    dorMissingFields: row.dorMissingFields,
    externalUrl: row.externalUrl,
    externalSyncStatus: row.externalSyncStatus as Issue["externalSyncStatus"],
    gateIteration: row.gateIteration,
    branchName: row.branchName,
  };
}
