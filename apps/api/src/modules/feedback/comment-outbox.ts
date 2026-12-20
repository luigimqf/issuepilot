// Comentários no issue tracker pedidos dentro de uma gravação da feature 012. O texto só existe no job
// (feature 009): ele entra na fila com a espera de 5 s antes de a transação terminar; se a transação falhar,
// os jobs são retirados antes de rodar; se a fila recusar, a rota responde 503 e nada é gravado. O job leva
// `awaitsRequestEvent`: o worker confere o `issue.comment_requested` antes de publicar, então o comentário de
// uma transação que nunca foi confirmada (a API caiu antes do commit) não sai.
import { WORKFLOW_MESSAGES } from "@issue-pilot/contracts";
import { appendEvent, type Tx } from "@issue-pilot/db";
import type { IssueCommentJobData } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { EventActor } from "../../common/guards/actor.js";
import type { WorkflowQueue } from "../../infra/queues.js";

export type CommentReason = "feedback" | "override" | "scope_change" | "escalated" | "pull_request";

export class CommentOutbox {
  private readonly jobs: IssueCommentJobData[] = [];

  constructor(
    private readonly queue: WorkflowQueue,
    private readonly issue: { tenantId: string; id: string; projectId: string },
  ) {}

  /** Enfileira o comentário e grava o `issue.comment_requested` (sem o texto) na transação. */
  async add(
    tx: Tx,
    input: { body: string; reason: CommentReason; actor: EventActor; feedbackId?: string },
  ): Promise<void> {
    const job: IssueCommentJobData = {
      tenantId: this.issue.tenantId,
      issueId: this.issue.id,
      commentId: uuidv7(),
      body: input.body,
      ...(input.feedbackId ? { feedbackId: input.feedbackId } : {}),
      // O worker só publica depois de ver o evento desta transação: se a API cair antes do commit, o
      // comentário não sai.
      awaitsRequestEvent: true,
    };
    try {
      await this.queue.enqueueComment(job);
    } catch {
      throw ApiError.serviceUnavailable(WORKFLOW_MESSAGES.commentQueueUnavailable);
    }
    this.jobs.push(job);
    await appendEvent(tx, {
      tenantId: this.issue.tenantId,
      eventType: "issue.comment_requested",
      ...input.actor,
      projectId: this.issue.projectId,
      issueId: this.issue.id,
      // Nunca o texto: é conteúdo do usuário.
      payload: { commentId: job.commentId, length: input.body.length, reason: input.reason },
    });
  }

  /** A gravação falhou: os comentários já enfileirados não devem sair. */
  async cancel(): Promise<void> {
    for (const job of this.jobs.splice(0)) await this.queue.cancelComment(job);
  }
}
