import type { GateRun, Issue, User } from "@issue-pilot/contracts";
import type { GateRunRow, IssueRow } from "@issue-pilot/db";

/** Linha de `gate_runs` → `GateRun` do contrato. */
export function toGateRun(row: GateRunRow): GateRun {
  return {
    id: row.id,
    specVersion: row.specVersion,
    cycle: row.cycle,
    iteration: row.iteration,
    agent: row.agent,
    result: row.result,
    blocking: row.blocking,
    summary: row.summary,
    findings: row.findings,
    commitSha: row.commitSha,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * A tarefa foi editada no tracker depois da versão atual da spec (feature 011): a entrada grava
 * `external_updated_at` a cada edição (feature 010), e a comparação é com a data da versão. Sem spec, falso.
 */
export function editedSinceSpec(row: IssueRow, spec: { createdAt: Date } | null): boolean {
  return spec !== null && row.externalUpdatedAt !== null && row.externalUpdatedAt > spec.createdAt;
}

/**
 * Linha de `issues` → `Issue` do contrato. O responsável e a versão atual da spec vêm já lidos por quem
 * chama (nulos sem responsável e sem spec), para a listagem ler todos de uma vez.
 */
export function toIssue(
  row: IssueRow,
  assignee: User | null,
  spec: { createdAt: Date } | null = null,
): Issue {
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
    dorResult: row.dorResult,
    dorMissingFields: row.dorMissingFields,
    externalUrl: row.externalUrl,
    externalSyncStatus: row.externalSyncStatus as Issue["externalSyncStatus"],
    externallyUpdatedSinceSpec: editedSinceSpec(row, spec),
    gateIteration: row.gateIteration,
    branchName: row.branchName,
  };
}
