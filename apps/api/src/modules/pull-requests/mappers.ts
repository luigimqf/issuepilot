import type { PullRequest } from "@issue-pilot/contracts";
import type { PullRequestRow } from "@issue-pilot/db";

/** Linha de `pull_requests` → `PullRequest` do contrato. */
export function toPullRequest(row: PullRequestRow): PullRequest {
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    number: row.number,
    url: row.url,
    state: row.state,
    headBranch: row.headBranch,
    baseBranch: row.baseBranch,
    pendingReview:
      row.pendingReviewLogin && row.pendingReviewUrl
        ? { login: row.pendingReviewLogin, url: row.pendingReviewUrl }
        : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
