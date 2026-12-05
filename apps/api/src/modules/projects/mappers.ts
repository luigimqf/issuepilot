// Linhas do banco → corpo do contrato (Project, Repository).
import type { Project, Repository } from "@issue-pilot/contracts";
import type { ProjectRow, ProjectWithRepositories, RepositoryRow } from "@issue-pilot/db";

export function toRepository(row: RepositoryRow): Repository {
  return {
    id: row.id,
    projectId: row.projectId,
    provider: row.provider,
    fullName: row.fullName,
    defaultBranch: row.defaultBranch,
    claudeMd: {
      status: row.claudeMdStatus,
      commitSha: row.claudeMdCommitSha,
      missingSections: row.claudeMdMissingSections,
      checkedAt: row.claudeMdCheckedAt?.toISOString() ?? null,
    },
  };
}

export function toProject(row: ProjectRow, repositories: RepositoryRow[] = []): Project {
  return {
    id: row.id,
    name: row.name,
    issueTrackerProjectKey: row.issueTrackerProjectKey,
    archived: row.archivedAt !== null,
    repositories: repositories.map(toRepository),
    createdAt: row.createdAt.toISOString(),
  };
}

export const toProjectWithRepositories = (row: ProjectWithRepositories): Project =>
  toProject(row, row.repositories);
