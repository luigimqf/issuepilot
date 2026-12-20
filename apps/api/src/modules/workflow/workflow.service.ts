// Transições da tarefa (RF-014; feature 009). A máquina de estados de `packages/domain` decide; o estado e
// o `issue.transitioned` são gravados na mesma transação (`issuesRepo.applyTransition`); a sincronização
// com o issue tracker é enfileirada depois do commit.
import { Inject, Injectable } from "@nestjs/common";
import {
  branchHasIssueKey,
  GATE_MESSAGES,
  isValidBranchName,
  PR_MESSAGES,
  WORKFLOW_MESSAGES,
  type Issue,
  type IssueCommentInput,
  type IssueTransitionInput,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  issuesRepo,
  pullRequestsRepo,
  repositoriesRepo,
  specsRepo,
  type DbClient,
  type IssueRow,
  type Tx,
} from "@issue-pilot/db";
import {
  decideTransition,
  hasDedicatedRoute,
  invalidTransitionMessage,
  pendingDelta,
  reviewAllowsImplementation,
  TRANSITION_ACTOR_NOT_ALLOWED_MESSAGE,
  type TransitionActor,
  type TransitionEffects,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import { actorOf } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { ConfigHealthService } from "../config-health/config-health.service.js";
import { pendingFeedbackApplications } from "../feedback/presenter.js";
import { findIssueRepository } from "../specs/spec-context.service.js";
import { findExecutableIssue, presentIssue } from "./issue-access.js";

@Injectable()
export class WorkflowService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
    private readonly health: ConfigHealthService,
  ) {}

  /** POST /issues/{issueKey}/transitions (transitionIssue). */
  async transition(auth: UserAuth, issueKey: string, input: IssueTransitionInput): Promise<Issue> {
    // Com o header do agente (token de CLI), quem pede é o agente; senão, o próprio dev.
    const actor: TransitionActor = auth.agent
      ? { type: "agent", agent: auth.agent }
      : { type: "user" };
    if (input.to === "implementing") {
      // As recusas baratas antes da saúde, que abre as próprias transações.
      await this.db.withTenant(auth.tenantId, async (tx) => {
        const issue = await findExecutableIssue(tx, auth, issueKey);
        decide(issue, input.to, actor);
        await assertImplementable(tx, auth, issue, input);
      });
      // Pendência bloqueante na configuração (422, feature 008), como no contexto.
      await this.health.assertNoBlocking(auth.tenantId, input.repositoryId!);
    }
    const updated = await this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await findExecutableIssue(tx, auth, issueKey);
      // Com a linha travada: o plano e a branch conferidos aqui não mudam até o commit (feature 013).
      const issue = (await issuesRepo.findById(tx, found.id, { lock: "update" })) ?? found;
      const effects = decide(issue, input.to, actor);
      if (input.to === "implementing") await assertImplementable(tx, auth, issue, input);
      if (input.to === "quality_check") await assertPlanExecuted(tx, issue);
      const row = await issuesRepo.applyTransition(tx, {
        issue,
        to: input.to,
        effects,
        branchName: input.branchName,
        actor: actorOf(auth),
        payload: { trigger: "api", ...(input.reason ? { reason: input.reason } : {}) },
      });
      if (!row) {
        // Outra transição venceu entre a leitura e a gravação: responde pelo estado de agora.
        const current = await issuesRepo.findById(tx, issue.id);
        throw invalidTransition(current?.state ?? issue.state, input.to);
      }
      return presentIssue(tx, row);
    });
    // Depois do commit: o status e as labels do Jira seguem o mapeamento do tenant (worker).
    await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: updated.id });
    return updated;
  }

  /** POST /issues/{issueKey}/comments (addIssueComment): o worker publica no issue tracker. */
  async comment(auth: UserAuth, issueKey: string, input: IssueCommentInput): Promise<void> {
    const issue = await this.db.withTenant(auth.tenantId, (tx) =>
      findExecutableIssue(tx, auth, issueKey),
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
}

/** A máquina de estados decide; transição inexistente → 409, de outro ator ou com rota própria → 403. */
function decide(issue: IssueRow, to: IssueRow["state"], actor: TransitionActor): TransitionEffects {
  // Salvar a spec, aprovar o plano e aprovar a implementação têm rota própria (features 011 a 014): aqui elas
  // não passam, nem com o header do agente (que é autodeclarado).
  if (hasDedicatedRoute(issue.state, to)) {
    throw ApiError.forbidden(TRANSITION_ACTOR_NOT_ALLOWED_MESSAGE);
  }
  const decision = decideTransition({ from: issue.state, to, actor });
  if (decision.ok) return decision.effects;
  if (decision.error === "actor_not_allowed") {
    throw ApiError.forbidden(TRANSITION_ACTOR_NOT_ALLOWED_MESSAGE);
  }
  throw invalidTransition(issue.state, to);
}

/**
 * Ida a `implementing` (feature 013): a branch tem nome válido, contém a chave da tarefa, não é o branch padrão e é
 * a mesma das execuções anteriores, e o repositório local é aquele para o qual a versão atual da spec foi escrita (P7).
 */
async function assertImplementable(
  tx: Tx,
  auth: UserAuth,
  issue: IssueRow,
  input: IssueTransitionInput,
): Promise<void> {
  const key = issue.externalKey;
  // Da revisão, só depois de o revisor pedir mudanças (feature 014, 2026-12-19): o webhook registra o pedido
  // e é o dev quem volta a implementar.
  if (issue.state === "in_code_review") {
    const pullRequest = await pullRequestsRepo.findByIssue(tx, issue.id);
    const pending = (await pendingFeedbackApplications(tx, issue)).some(
      (item) => item.feedback.source === "reviewer",
    );
    if (
      !reviewAllowsImplementation({
        pullRequestState: pullRequest?.state ?? null,
        reviewerFeedbackPending: pending,
      })
    ) {
      throw ApiError.conflict(PR_MESSAGES.noChangesRequested(key));
    }
  }
  // Os dois são obrigatórios para este destino (schema do corpo).
  const branchName = input.branchName!;
  if (!isValidBranchName(branchName) || !branchHasIssueKey(branchName, key)) {
    throw invalidBranch(branchName, key);
  }
  if (issue.branchName && issue.branchName !== branchName) {
    throw ApiError.conflict(GATE_MESSAGES.otherBranch(key, issue.branchName));
  }
  const repository = await findIssueRepository(tx, auth, issue, input.repositoryId!);
  if (branchName === repository.defaultBranch) throw invalidBranch(branchName, key);
  const spec = await specsRepo.findSpecByIssue(tx, issue.id);
  if (spec && spec.current.repositoryId !== input.repositoryId) {
    // Repositório desvinculado e vinculado de novo ganha outro id: sem a linha antiga não há com o que comparar,
    // e o dev não fica preso a uma spec que não pode mais ser implementada.
    const expected = await repositoriesRepo.findRepository(tx, spec.current.repositoryId);
    if (expected) {
      throw ApiError.conflict(
        GATE_MESSAGES.otherRepository(spec.spec.currentVersion, key, expected.fullName),
      );
    }
  }
}

function invalidBranch(branchName: string, key: string): ApiError {
  const message = GATE_MESSAGES.invalidBranch(branchName, key);
  return ApiError.validation(message, [{ field: "branchName", message }]);
}

/** Os gates só abrem com o plano executado: nada pendente nem por reverter (feature 013). */
async function assertPlanExecuted(tx: Tx, issue: IssueRow): Promise<void> {
  const spec = await specsRepo.findSpecByIssue(tx, issue.id);
  const pending = pendingDelta(spec?.tasks ?? []);
  if (pending.length > 0) {
    throw ApiError.conflict(GATE_MESSAGES.pendingDelta(pending.map((task) => task.code)));
  }
  // O pedido aceito do revisor ainda não virou versão da spec (feature 014, P1): sem o delta, os gates
  // aprovariam o mesmo código que ele pediu para mudar.
  const review = (await pendingFeedbackApplications(tx, issue)).find(
    (item) => item.feedback.source === "reviewer",
  );
  if (review) {
    throw ApiError.conflict(
      PR_MESSAGES.reviewerDeltaPending(review.feedback.reviewerLogin ?? "", issue.externalKey),
    );
  }
}

function invalidTransition(from: IssueRow["state"], to: IssueRow["state"]): ApiError {
  return ApiError.conflict(invalidTransitionMessage(from, to), "INVALID_TRANSITION");
}
