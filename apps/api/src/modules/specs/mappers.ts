// Linhas do banco → corpo do contrato (Spec, SpecVersion, PlanTask).
import type { PlanTask, Spec, SpecVersion } from "@issue-pilot/contracts";
import type { PlanTaskRow, SpecVersionRow, SpecView } from "@issue-pilot/db";

export function toPlanTask(row: PlanTaskRow): PlanTask {
  return {
    code: row.code,
    description: row.description,
    coversAcceptanceCriteria: row.coversAcceptanceCriteria,
    expectedTests: row.expectedTests,
    status: row.status,
    introducedInVersion: row.introducedInVersion,
    invalidatedInVersion: row.invalidatedInVersion,
    completedAt: row.completedAt?.toISOString() ?? null,
    completedCommitSha: row.completedCommitSha,
    revertedAt: row.revertedAt?.toISOString() ?? null,
    revertedCommitSha: row.revertedCommitSha,
  };
}

export function toSpecVersion(row: SpecVersionRow): SpecVersion {
  return {
    version: row.version,
    repositoryId: row.repositoryId,
    contentMd: row.contentMd,
    planJson: row.planJson,
    contentSha256: row.contentSha256,
    acceptanceCriteria: row.acceptanceCriteria,
    sources: row.sources,
    createdFromFeedbackId: row.createdFromFeedbackId,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toSpec(issueKey: string, view: SpecView): Spec {
  return {
    issueKey,
    currentVersion: view.spec.currentVersion,
    approvedVersion: view.spec.approvedVersion,
    current: toSpecVersion(view.current),
    planTasks: view.tasks.map(toPlanTask),
  };
}
