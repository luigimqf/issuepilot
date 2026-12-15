// Envio e histórico de feedback (RF-018; feature 012). O julgamento roda no worker (ADR-0014): a API enfileira
// e espera o veredito das regras, dos trechos da base de conhecimento e dos critérios de aceite, decide o
// resultado (`decideFeedbackOutcome`, do domínio) e grava o feedback com o efeito do resultado na mesma
// transação. A versão que aplica um feedback aceito é escrita pelo Claude Code do dev e salva pelo `save_spec`
// (ADR-0015).
import { Inject, Injectable } from "@nestjs/common";
import {
  CHECKPOINT_BY_STATE,
  FEEDBACK_MESSAGES,
  type Feedback,
  type FeedbackInput,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  feedbacksRepo,
  identityRepo,
  issuesRepo,
  isUniqueViolation,
  scopeChangesRepo,
  specsRepo,
  type DbClient,
  type FeedbackConflictJson,
  type IssueRow,
  type Tx,
} from "@issue-pilot/db";
import {
  decideFeedbackOutcome,
  decideTransition,
  feedbackCheckpointOf,
  type RuleConflictJobResult,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { EventActor } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { findIssueRepository } from "../specs/spec-context.service.js";
import { SpecsService } from "../specs/specs.service.js";
import { findExecutableIssue, findVisibleIssue } from "../workflow/issue-access.js";
import { CommentOutbox } from "./comment-outbox.js";
import {
  FEEDBACK_SYSTEM_ACTOR,
  pendingFeedbackApplications,
  presentFeedbacks,
} from "./presenter.js";

const wrongState = () => ApiError.conflict(FEEDBACK_MESSAGES.wrongState, "INVALID_TRANSITION");

/**
 * Um feedback liberado ainda espera a versão que o aplica: outro, enviado agora, faria um dos dois perder a
 * vez sem aviso quando a versão do primeiro fosse salva (spec 012, P10).
 */
async function assertNoPendingApplication(tx: Tx, issue: IssueRow): Promise<void> {
  if ((await pendingFeedbackApplications(tx, issue)).length > 0) {
    throw ApiError.conflict(FEEDBACK_MESSAGES.pendingApplication(issue.externalKey));
  }
}

type Verdict = Extract<RuleConflictJobResult, { status: "ok" }>;

/** Os conflitos como ficam gravados no feedback (título e versão são lidos na consulta). */
const conflictRecords = (verdict: Verdict): FeedbackConflictJson[] => [
  ...verdict.conflicts.map((conflict) => ({
    source: "rule" as const,
    ruleVersionId: conflict.ruleVersionId,
    severity: conflict.severity,
    explanation: conflict.explanation,
  })),
  ...(verdict.documentConflicts ?? []).map((conflict) => ({
    source: "document" as const,
    documentId: conflict.documentId,
    documentVersionId: conflict.documentVersionId,
    severity: "blocker" as const,
    explanation: conflict.explanation,
  })),
];

@Injectable()
export class FeedbackService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
    private readonly specs: SpecsService,
  ) {}

  /** GET /issues/{issueKey}/feedback (listFeedback). */
  async list(auth: UserAuth, issueKey: string): Promise<{ data: Feedback[] }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findVisibleIssue(tx, auth, issueKey);
      const rows = await feedbacksRepo.listFeedbackByIssue(tx, issue.id);
      return { data: await presentFeedbacks(tx, issue, rows) };
    });
  }

  /** POST /issues/{issueKey}/feedback (submitFeedback; `/issue-pilot:feedback`). */
  async submit(auth: UserAuth, issueKey: string, input: FeedbackInput): Promise<Feedback> {
    // Antes do veredito (que custa uma chamada de IA): acesso, estado, spec e repositório.
    const issue = await this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await findExecutableIssue(tx, auth, issueKey);
      if (!feedbackCheckpointOf(found.state)) throw wrongState();
      if (!(await specsRepo.findSpecByIssue(tx, found.id))) {
        throw ApiError.conflict(FEEDBACK_MESSAGES.noSpec(found.externalKey));
      }
      await findIssueRepository(tx, auth, found, input.repositoryId);
      await assertNoPendingApplication(tx, found);
      return found;
    });

    const verdict = await this.specs.runConflictCheck(
      auth,
      issue,
      input.repositoryId,
      "feedback",
      input.body,
      FEEDBACK_MESSAGES.conflictCheckUnavailable,
    );
    const justification = input.warningJustification?.trim() || null;
    const conflicts = conflictRecords(verdict);
    const decision = decideFeedbackOutcome({
      conflicts,
      scopeChange: verdict.scopeChange ?? {
        detected: false,
        affectedAcceptanceCriteria: [],
        explanation: null,
      },
      justification,
    });

    // O feedback é sempre do dev, mesmo quando a chamada traz o header de um agente.
    const actor: EventActor = { actorType: "user", actorId: auth.userId };
    const outbox = new CommentOutbox(this.queue, {
      tenantId: auth.tenantId,
      id: issue.id,
      projectId: issue.projectId,
    });
    const feedbackId = uuidv7();
    let moved = false;
    try {
      const feedback = await this.db.withTenant(auth.tenantId, async (tx) => {
        // Com a linha travada: a tarefa pode ter saído do checkpoint enquanto esta esperava o veredito.
        const locked = await issuesRepo.findById(tx, issue.id, { lock: "update" });
        const checkpoint = locked ? feedbackCheckpointOf(locked.state) : null;
        if (!locked || !checkpoint) throw wrongState();
        // De novo com a trava: dois envios ao mesmo tempo passam os dois pela primeira conferência.
        await assertNoPendingApplication(tx, locked);

        const row = await feedbacksRepo.insertFeedback(tx, {
          id: feedbackId,
          tenantId: auth.tenantId,
          issueId: locked.id,
          repositoryId: input.repositoryId,
          checkpoint,
          source: "developer",
          authorUserId: auth.userId,
          body: input.body,
          outcome: decision.outcome,
          conflicts,
          scopeVerdict: decision.outcome === "rejected_conflict" ? decision.scopeVerdict : null,
          warningJustification: justification,
        });
        const scope = decision.outcome === "scope_change" ? decision.scope : null;
        await appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: "feedback.submitted",
          ...actor,
          projectId: locked.projectId,
          issueId: locked.id,
          ruleVersionIds: verdict.conflicts.map((conflict) => conflict.ruleVersionId),
          // Nunca o texto do feedback; a justificativa vai porque a auditoria a exige (spec 012, Q5).
          payload: {
            feedbackId,
            checkpoint,
            outcome: decision.outcome,
            ruleVersionIds: verdict.conflicts.map((conflict) => conflict.ruleVersionId),
            documentVersionIds: (verdict.documentConflicts ?? []).map(
              (conflict) => conflict.documentVersionId,
            ),
            affectedAcceptanceCriteria: scope?.affectedAcceptanceCriteria ?? [],
            warningJustification: justification,
          },
        });

        let current: IssueRow = locked;
        const transition = async (
          to: IssueRow["state"],
          by: { type: "user" } | { type: "system" },
          trigger: string,
        ) => {
          const decided = decideTransition({ from: locked.state, to, actor: by });
          const next = decided.ok
            ? await issuesRepo.applyTransition(tx, {
                issue: locked,
                to,
                effects: decided.effects,
                actor: by.type === "user" ? actor : FEEDBACK_SYSTEM_ACTOR,
                payload: { trigger, feedbackId },
              })
            : null;
          if (!next) throw wrongState();
          current = next;
          moved = true;
        };

        if (scope) {
          try {
            await scopeChangesRepo.insertScopeChange(tx, {
              id: uuidv7(),
              tenantId: auth.tenantId,
              issueId: locked.id,
              feedbackId,
              affectedAcceptanceCriteria: scope.affectedAcceptanceCriteria,
              explanation: scope.explanation,
              returnState: locked.state,
            });
          } catch (error) {
            // A tarefa já tem uma mudança de escopo pendente: ela não está num checkpoint do dev.
            if (isUniqueViolation(error, "scope_changes_pending_issue_key")) throw wrongState();
            throw error;
          }
          await outbox.add(tx, {
            reason: "scope_change",
            actor: FEEDBACK_SYSTEM_ACTOR,
            feedbackId,
            body: FEEDBACK_MESSAGES.commentScopeChange({
              body: input.body,
              acs: scope.affectedAcceptanceCriteria,
              explanation: scope.explanation,
            }),
          });
          await transition("needs_info", { type: "system" }, "scope_change");
        } else if (decision.outcome === "accepted") {
          const author = await identityRepo.findUserById(tx, auth.userId);
          await outbox.add(tx, {
            reason: "feedback",
            actor,
            feedbackId,
            body: FEEDBACK_MESSAGES.commentFeedback({
              author: author?.name ?? "",
              checkpoint: CHECKPOINT_BY_STATE[locked.state]!.number,
              body: input.body,
              justification,
            }),
          });
          // No checkpoint 2 a tarefa só anda quando o delta é salvo (`save_spec`, ADR-0015).
          if (checkpoint === "plan")
            await transition("spec_generating", { type: "user" }, "feedback");
        }
        const [presented] = await presentFeedbacks(tx, current, [row]);
        return presented!;
      });
      // Depois do commit: o status e as labels do Jira seguem o mapeamento do tenant (worker).
      if (moved) await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: issue.id });
      return feedback;
    } catch (error) {
      await outbox.cancel();
      throw error;
    }
  }
}
