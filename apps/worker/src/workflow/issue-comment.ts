// Job `issue.comment` (feature 009): publica no issue tracker o comentário pedido pela API, com as mesmas
// tentativas da sincronização. O texto só vive no job: nunca vai para evento nem para log. Uma nova
// tentativa depois de uma resposta perdida do Jira pode duplicar o comentário (risco aceito na spec 009).
import { appendEvent, feedbacksRepo, integrationsRepo, issuesRepo } from "@issue-pilot/db";
import {
  WORKFLOW_SYSTEM_ACTORS,
  type ExternalSyncError,
  type IssueCommentJobData,
} from "@issue-pilot/domain";
import {
  isRecord,
  isUnrecoverable,
  isUuid,
  openIssueTracker,
  syncErrorOf,
  type TrackerDeps,
} from "./tracker.js";

export type IssueCommentDeps = TrackerDeps;

export type IssueCommentOutcome = "posted" | "failed" | "skipped";

const SYSTEM = { actorType: "system", actorId: WORKFLOW_SYSTEM_ACTORS.comment } as const;

export async function processIssueComment(
  deps: IssueCommentDeps,
  data: IssueCommentJobData,
  options: { lastAttempt: boolean },
): Promise<IssueCommentOutcome> {
  if (
    !isRecord(data) ||
    !isUuid(data.tenantId) ||
    !isUuid(data.issueId) ||
    typeof data.commentId !== "string" ||
    data.commentId === "" ||
    typeof data.body !== "string" ||
    data.body === ""
  ) {
    return "skipped";
  }
  const { tenantId, issueId, commentId, body } = data;

  const context = await deps.db.withTenant(tenantId, async (tx) => {
    const issue = await issuesRepo.findById(tx, issueId);
    if (!issue) return null;
    return { issue, integration: await integrationsRepo.findIntegrationByProvider(tx, "jira") };
  });
  if (!context) return "skipped";
  const { issue } = context;

  const recordFailure = (error: ExternalSyncError) =>
    deps.db.withTenant(tenantId, (tx) =>
      appendEvent(tx, {
        tenantId,
        eventType: "issue.comment_failed",
        ...SYSTEM,
        projectId: issue.projectId,
        issueId: issue.id,
        payload: { commentId, error },
      }),
    );

  let externalCommentId: string;
  try {
    const tracker = await openIssueTracker(deps, tenantId, context.integration);
    externalCommentId = (await tracker.addComment(issue.externalKey, body)).id;
  } catch (error) {
    const code: ExternalSyncError = syncErrorOf(error);
    if (!isUnrecoverable(code) && !options.lastAttempt) throw error;
    await recordFailure(code);
    return "failed";
  }
  // No mesmo commit do evento: o comentário de um feedback (feature 012) guarda o id publicado.
  const feedbackId = isUuid(data.feedbackId) ? data.feedbackId : null;
  await deps.db.withTenant(tenantId, async (tx) => {
    await appendEvent(tx, {
      tenantId,
      eventType: "issue.comment_posted",
      ...SYSTEM,
      projectId: issue.projectId,
      issueId: issue.id,
      payload: { commentId, externalCommentId },
    });
    if (feedbackId) await feedbacksRepo.setExternalCommentId(tx, feedbackId, externalCommentId);
  });
  return "posted";
}
