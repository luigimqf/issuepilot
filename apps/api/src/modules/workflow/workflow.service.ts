// Transições da tarefa (RF-014; feature 009). A máquina de estados de `packages/domain` decide; o estado e
// o `issue.transitioned` são gravados na mesma transação (`issuesRepo.applyTransition`); a sincronização
// com o issue tracker é enfileirada depois do commit.
import { Inject, Injectable } from "@nestjs/common";
import {
  WORKFLOW_MESSAGES,
  type Issue,
  type IssueCommentInput,
  type IssueTransitionInput,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  identityRepo,
  issuesRepo,
  type DbClient,
  type IssueRow,
  type Tx,
} from "@issue-pilot/db";
import {
  can,
  decideTransition,
  hasAccessToProject,
  invalidTransitionMessage,
  TRANSITION_ACTOR_NOT_ALLOWED_MESSAGE,
  type TransitionActor,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import { actorOf } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { toUser } from "../identity/mappers.js";
import { toIssue } from "./mappers.js";

@Injectable()
export class WorkflowService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
  ) {}

  /** POST /issues/{issueKey}/transitions (transitionIssue). */
  async transition(auth: UserAuth, issueKey: string, input: IssueTransitionInput): Promise<Issue> {
    // Com o header do agente (token de CLI), quem pede é o agente; senão, o próprio dev.
    const actor: TransitionActor = auth.agent
      ? { type: "agent", agent: auth.agent }
      : { type: "user" };
    const updated = await this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await this.findExecutable(tx, auth, issueKey);
      const decision = decideTransition({ from: issue.state, to: input.to, actor });
      if (!decision.ok) {
        if (decision.error === "actor_not_allowed") {
          throw ApiError.forbidden(TRANSITION_ACTOR_NOT_ALLOWED_MESSAGE);
        }
        throw invalidTransition(issue.state, input.to);
      }
      const row = await issuesRepo.applyTransition(tx, {
        issue,
        to: input.to,
        effects: decision.effects,
        actor: actorOf(auth),
        payload: { trigger: "api", ...(input.reason ? { reason: input.reason } : {}) },
      });
      if (!row) {
        // Outra transição venceu entre a leitura e a gravação: responde pelo estado de agora.
        const current = await issuesRepo.findById(tx, issue.id);
        throw invalidTransition(current?.state ?? issue.state, input.to);
      }
      const assignee = row.assigneeUserId
        ? await identityRepo.findUserById(tx, row.assigneeUserId)
        : null;
      return toIssue(row, assignee ? toUser(assignee) : null);
    });
    // Depois do commit: o status e as labels do Jira seguem o mapeamento do tenant (worker).
    await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: updated.id });
    return updated;
  }

  /** POST /issues/{issueKey}/comments (addIssueComment): o worker publica no issue tracker. */
  async comment(auth: UserAuth, issueKey: string, input: IssueCommentInput): Promise<void> {
    const issue = await this.db.withTenant(auth.tenantId, (tx) =>
      this.findExecutable(tx, auth, issueKey),
    );
    const job = {
      tenantId: auth.tenantId,
      issueId: issue.id,
      commentId: uuidv7(),
      body: input.body,
    };
    try {
      await this.queue.enqueueComment(job);
    } catch {
      // O texto só existe no job: sem fila, nada fica pendente.
      throw ApiError.serviceUnavailable(WORKFLOW_MESSAGES.commentQueueUnavailable);
    }
    try {
      await this.db.withTenant(auth.tenantId, (tx) =>
        appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: "issue.comment_requested",
          ...actorOf(auth),
          projectId: issue.projectId,
          issueId: issue.id,
          // Nunca o texto: é conteúdo do usuário.
          payload: { commentId: job.commentId, length: input.body.length },
        }),
      );
    } catch (error) {
      // Sem o registro do pedido, o comentário não deve sair: o job ainda espera os 5 s e é retirado. A
      // resposta é 500 (ErrorFilter); a retirada que falhar fica no log da fila, sem o texto.
      await this.queue.cancelComment(job);
      throw error;
    }
  }

  /**
   * A tarefa pela chave, com `pipeline.execute` no projeto dela. Tarefa inexistente ou de projeto que o
   * usuário não enxerga → 404; projeto visível sem a permissão → 403.
   */
  private async findExecutable(tx: Tx, auth: UserAuth, issueKey: string): Promise<IssueRow> {
    const issue = await issuesRepo.findByKey(tx, issueKey);
    if (!issue || !hasAccessToProject(auth.permissions, issue.projectId)) {
      throw ApiError.notFound(WORKFLOW_MESSAGES.issueNotFound);
    }
    if (!can(auth.permissions, "pipeline.execute", issue.projectId)) throw ApiError.forbidden();
    return issue;
  }
}

function invalidTransition(from: IssueRow["state"], to: IssueRow["state"]): ApiError {
  return ApiError.conflict(invalidTransitionMessage(from, to), "INVALID_TRANSITION");
}
