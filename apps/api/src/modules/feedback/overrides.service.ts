// Pedidos de override e a decisão de quem tem `overrides.approve` (RF-019; feature 012). Um pedido por
// conflito bloqueante do feedback (regra blocker ou documento); o feedback só é liberado com todos aprovados,
// e um negado fecha os demais. A decisão não escreve spec: libera o feedback, e o dev o aplica com
// `/issue-pilot:feedback --apply` (ADR-0015).
import { Inject, Injectable } from "@nestjs/common";
import {
  FEEDBACK_LIMITS,
  FEEDBACK_MESSAGES,
  type Override,
  type OverrideDecisionInput,
  type OverrideRequestInput,
  type OverrideStatus,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  feedbacksRepo,
  identityRepo,
  issuesRepo,
  isUniqueViolation,
  overridesRepo,
  scopeChangesRepo,
  specsRepo,
  type ConflictTargets,
  type DbClient,
  type FeedbackRow,
  type IssueRow,
  type OverrideRow,
  type Tx,
} from "@issue-pilot/db";
import {
  can,
  canRequestOverride,
  decideOverride,
  decideTransition,
  hasAccessToProject,
  type EffectivePermission,
  type Permission,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { EventActor } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { CommentOutbox } from "./comment-outbox.js";
import { FEEDBACK_SYSTEM_ACTOR, presentOverrides } from "./presenter.js";

/** Projetos em que o usuário tem a permissão: `null` = todos (atribuição no tenant inteiro). */
export function projectsWithPermission(
  permissions: readonly EffectivePermission[],
  permission: Permission,
): string[] | null {
  const granted = permissions.filter((p) => p.permission === permission);
  if (granted.some((p) => p.projectId === null)) return null;
  return [...new Set(granted.map((p) => p.projectId!))];
}

/** A regra ou o documento do pedido, como os textos dos comentários o citam. */
function targetOf(row: OverrideRow, targets: ConflictTargets) {
  if (row.documentVersionId) {
    const document = targets.documents.get(row.documentVersionId);
    return {
      source: "document" as const,
      document: document ? { title: document.title, version: document.version } : null,
    };
  }
  const rule = row.ruleVersionId ? targets.rules.get(row.ruleVersionId) : undefined;
  return {
    source: "rule" as const,
    ruleTitle: rule?.title ?? null,
    ruleVersion: rule?.version ?? null,
  };
}

const targetsOf = (tx: Tx, rows: readonly OverrideRow[]) =>
  feedbacksRepo.findConflictTargets(tx, {
    ruleVersionIds: rows.flatMap((row) => (row.ruleVersionId ? [row.ruleVersionId] : [])),
    documentVersionIds: rows.flatMap((row) =>
      row.documentVersionId ? [row.documentVersionId] : [],
    ),
  });

const eventPayload = (row: OverrideRow) => ({
  overrideId: row.id,
  feedbackId: row.feedbackId,
  ruleVersionId: row.ruleVersionId,
  documentVersionId: row.documentVersionId,
  // A justificativa vai para a auditoria (spec 012, cenário "Override aprovado"); a nota, não.
  justification: row.justification,
  requestedBy: row.requestedBy,
});

const conflict = (message: string) => ApiError.conflict(message);

/** Data da versão atual da spec da tarefa: um feedback anterior a ela perdeu a vez. */
const currentSpecDate = async (tx: Tx, issueId: string): Promise<Date | null> =>
  (await specsRepo.currentVersionsByIssue(tx, [issueId])).get(issueId)?.createdAt ?? null;

@Injectable()
export class OverridesService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
  ) {}

  /** GET /overrides (listOverrides): só os dos projetos em que o usuário tem `overrides.approve`. */
  async list(auth: UserAuth, status?: OverrideStatus): Promise<{ data: Override[] }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const views = await overridesRepo.listOverrides(tx, {
        status,
        projectIds: projectsWithPermission(auth.permissions, "overrides.approve"),
        limit: FEEDBACK_LIMITS.list,
      });
      return { data: await presentOverrides(tx, views) };
    });
  }

  /** POST /feedback/{feedbackId}/overrides (requestOverride; `/issue-pilot:feedback --request-override`). */
  async request(
    auth: UserAuth,
    feedbackId: string,
    input: OverrideRequestInput,
  ): Promise<{ data: Override[] }> {
    const actor: EventActor = { actorType: "user", actorId: auth.userId };
    let outbox: CommentOutbox | null = null;
    try {
      return await this.db.withTenant(auth.tenantId, async (tx) => {
        const found = await feedbacksRepo.findFeedback(tx, feedbackId);
        const issue = found
          ? await issuesRepo.findById(tx, found.issueId, { lock: "update" })
          : null;
        if (!found || !issue || !hasAccessToProject(auth.permissions, issue.projectId)) {
          throw ApiError.notFound();
        }
        if (!can(auth.permissions, "pipeline.execute", issue.projectId)) throw ApiError.forbidden();
        // Com a tarefa travada: dois pedidos do mesmo feedback rodam em sequência.
        const feedback = (await feedbacksRepo.findFeedback(tx, feedbackId, { lock: "update" }))!;
        if (feedback.checkpoint === "pull_request")
          throw conflict(FEEDBACK_MESSAGES.notOverridable);
        const existing = await overridesRepo.listByFeedbackIds(tx, [feedback.id]);
        const decision = canRequestOverride({
          feedback: {
            outcome: feedback.outcome,
            authorUserId: feedback.authorUserId,
            checkpoint: feedback.checkpoint,
            conflicts: feedback.conflicts,
            createdAt: feedback.createdAt,
          },
          requesterId: auth.userId,
          issueState: issue.state,
          existingRequests: existing.length,
          currentSpecVersionCreatedAt: await currentSpecDate(tx, issue.id),
        });
        if (!decision.ok) {
          switch (decision.error) {
            // Só o autor pede: para os outros, o feedback não existe.
            case "not_author":
              throw ApiError.notFound();
            case "not_rejected":
              throw conflict(FEEDBACK_MESSAGES.notOverridable);
            case "warning_only":
              throw conflict(FEEDBACK_MESSAGES.warningNeedsJustification);
            case "already_requested":
              throw conflict(FEEDBACK_MESSAGES.overrideAlreadyRequested);
            case "not_in_checkpoint":
              throw conflict(FEEDBACK_MESSAGES.notInCheckpoint);
            case "superseded":
              throw conflict(FEEDBACK_MESSAGES.overrideSuperseded);
          }
        }
        const rows = await overridesRepo.insertOverrides(
          tx,
          decision.targets.map((target) => ({
            id: uuidv7(),
            tenantId: auth.tenantId,
            feedbackId: feedback.id,
            ruleVersionId: target.source === "rule" ? target.ruleVersionId : null,
            documentVersionId: target.source === "document" ? target.documentVersionId : null,
            explanation: target.explanation,
            requestedBy: auth.userId,
            justification: input.justification,
          })),
        );
        const requester = await identityRepo.findUserById(tx, auth.userId);
        const targets = await targetsOf(tx, rows);
        outbox = new CommentOutbox(this.queue, {
          tenantId: auth.tenantId,
          id: issue.id,
          projectId: issue.projectId,
        });
        for (const row of rows) {
          await appendEvent(tx, {
            tenantId: auth.tenantId,
            eventType: "override.requested",
            ...actor,
            projectId: issue.projectId,
            issueId: issue.id,
            ...(row.ruleVersionId ? { ruleVersionIds: [row.ruleVersionId] } : {}),
            payload: eventPayload(row),
          });
          await outbox.add(tx, {
            reason: "override",
            actor,
            body: FEEDBACK_MESSAGES.commentOverrideRequested(
              requester?.name ?? "",
              targetOf(row, targets),
            ),
          });
        }
        return {
          data: await presentOverrides(
            tx,
            rows.map((override) => ({ override, feedback, issue })),
          ),
        };
      });
    } catch (error) {
      await (outbox as CommentOutbox | null)?.cancel();
      throw error;
    }
  }

  /** POST /overrides/{overrideId}/decision (decideOverride): tela Aprovações pendentes. */
  async decide(
    auth: UserAuth,
    overrideId: string,
    input: OverrideDecisionInput,
  ): Promise<Override> {
    const actor: EventActor = { actorType: "user", actorId: auth.userId };
    const note = input.note?.trim() || null;
    let outbox: CommentOutbox | null = null;
    let movedIssueId: string | null = null;
    try {
      const decided = await this.db.withTenant(auth.tenantId, async (tx) => {
        const found = await overridesRepo.findOverride(tx, overrideId);
        if (!found || !hasAccessToProject(auth.permissions, found.issue.projectId)) {
          throw ApiError.notFound();
        }
        if (!can(auth.permissions, "overrides.approve", found.issue.projectId)) {
          throw ApiError.forbidden();
        }
        // A tarefa primeiro, depois o pedido: a decisão vale para o estado e os pedidos de agora.
        const issue = (await issuesRepo.findById(tx, found.issue.id, { lock: "update" }))!;
        const { override, feedback } = (await overridesRepo.findOverride(tx, overrideId, {
          lock: "update",
        }))!;
        if (feedback.checkpoint === "pull_request") throw ApiError.notFound();
        const siblings = (await overridesRepo.listByFeedbackIds(tx, [feedback.id])).filter(
          (row) => row.id !== override.id,
        );
        const decision = decideOverride({
          override,
          deciderId: auth.userId,
          decision: input.decision,
          checkpoint: feedback.checkpoint,
          issueState: issue.state,
          feedbackCreatedAt: feedback.createdAt,
          currentSpecVersionCreatedAt: await currentSpecDate(tx, issue.id),
          siblings,
        });
        if (!decision.ok) {
          throw conflict(
            decision.error === "requester"
              ? FEEDBACK_MESSAGES.requesterCannotDecide
              : decision.error === "not_in_checkpoint"
                ? FEEDBACK_MESSAGES.notInCheckpoint
                : decision.error === "superseded"
                  ? FEEDBACK_MESSAGES.overrideSuperseded
                  : FEEDBACK_MESSAGES.overrideAlreadyDecided,
          );
        }
        const row = await overridesRepo.decideOverride(tx, override.id, {
          status: decision.status,
          decidedBy: auth.userId,
          note,
        });
        if (!row) throw conflict(FEEDBACK_MESSAGES.overrideAlreadyDecided);

        const base = { tenantId: auth.tenantId, projectId: issue.projectId, issueId: issue.id };
        const record = (target: OverrideRow, by: EventActor, extra: Record<string, unknown>) =>
          appendEvent(tx, {
            ...base,
            eventType: "override.decided",
            ...by,
            ...(target.ruleVersionId ? { ruleVersionIds: [target.ruleVersionId] } : {}),
            payload: { ...eventPayload(target), decision: target.status, ...extra },
          });
        await record(row, actor, { decidedBy: auth.userId, hasNote: note !== null });
        for (const sibling of await overridesRepo.closeRequested(tx, decision.closeSiblingIds)) {
          await record(sibling, FEEDBACK_SYSTEM_ACTOR, {
            decidedBy: null,
            hasNote: false,
            reason: "sibling_denied",
          });
        }

        const decider = await identityRepo.findUserById(tx, auth.userId);
        const target = targetOf(row, await targetsOf(tx, [row]));
        outbox = new CommentOutbox(this.queue, { ...base, id: issue.id });
        await outbox.add(tx, {
          reason: "override",
          actor,
          body:
            decision.status === "approved"
              ? FEEDBACK_MESSAGES.commentOverrideApproved(
                  decider?.name ?? "",
                  target,
                  row.justification,
                )
              : FEEDBACK_MESSAGES.commentOverrideDenied(decider?.name ?? "", target),
        });

        if (decision.feedbackReleased) {
          const released = await feedbacksRepo.markOverridden(tx, feedback.id);
          // O override libera a regra, não a decisão do PO: se o julgamento também viu mudança de escopo, ela
          // nasce agora e a tarefa vai a `needs_info`, como num feedback de escopo.
          if (released?.scopeVerdict) {
            await this.openScopeChange(tx, outbox, issue, released);
            movedIssueId = issue.id;
          }
        }
        const [presented] = await presentOverrides(tx, [{ override: row, feedback, issue }]);
        return presented!;
      });
      if (movedIssueId) {
        await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: movedIssueId });
      }
      return decided;
    } catch (error) {
      await (outbox as CommentOutbox | null)?.cancel();
      throw error;
    }
  }

  private async openScopeChange(
    tx: Tx,
    outbox: CommentOutbox,
    issue: IssueRow,
    feedback: FeedbackRow,
  ): Promise<void> {
    const scope = feedback.scopeVerdict!;
    try {
      await scopeChangesRepo.insertScopeChange(tx, {
        id: uuidv7(),
        tenantId: feedback.tenantId,
        issueId: issue.id,
        feedbackId: feedback.id,
        affectedAcceptanceCriteria: scope.affectedAcceptanceCriteria,
        explanation: scope.explanation,
        returnState: issue.state,
      });
    } catch (error) {
      // A tarefa já tem uma mudança de escopo pendente: ela não está mais no checkpoint.
      if (isUniqueViolation(error, "scope_changes_pending_issue_key")) {
        throw conflict(FEEDBACK_MESSAGES.notInCheckpoint);
      }
      throw error;
    }
    await outbox.add(tx, {
      reason: "scope_change",
      actor: FEEDBACK_SYSTEM_ACTOR,
      feedbackId: feedback.id,
      body: FEEDBACK_MESSAGES.commentScopeChange({
        body: feedback.body,
        acs: scope.affectedAcceptanceCriteria,
        explanation: scope.explanation,
      }),
    });
    const decided = decideTransition({
      from: issue.state,
      to: "needs_info",
      actor: { type: "system" },
    });
    const moved = decided.ok
      ? await issuesRepo.applyTransition(tx, {
          issue,
          to: "needs_info",
          effects: decided.effects,
          actor: FEEDBACK_SYSTEM_ACTOR,
          payload: { trigger: "scope_change", feedbackId: feedback.id },
        })
      : null;
    if (!moved) throw conflict(FEEDBACK_MESSAGES.notInCheckpoint);
  }
}
