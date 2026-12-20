// PR da tarefa e os checkpoints 2 e 3 (RF-023, RF-024; feature 014, ADR-0018).
// A aprovação do checkpoint 2 só registra a decisão do dev: quem leva a tarefa a `pr_draft` é a abertura do PR,
// para a falha do GitHub não desfazer a aprovação (a nova tentativa é o `/issue-pilot:pr`). O servidor confia no
// resultado dos gates (ADR-0017), mas só publica o commit que eles avaliaram: o head da branch no GitHub é
// conferido na abertura do PR e no checkpoint 3. As chamadas ao GitHub ficam fora das transações; a gravação
// confere o estado de novo com a linha da tarefa travada.
import { Inject, Injectable } from "@nestjs/common";
import {
  FEEDBACK_MESSAGES,
  PR_MESSAGES,
  SPEC_MESSAGES,
  titleHasIssueKey,
  type ApprovalInput,
  type Issue,
  type PullRequest,
  type PullRequestContext,
  type PullRequestInput,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  companyProfilesRepo,
  gateRunsRepo,
  issuesRepo,
  projectProfilesRepo,
  pullRequestsRepo,
  repositoriesRepo,
  specsRepo,
  type DbClient,
  type IssueRow,
  type RepositoryRow,
  type Tx,
} from "@issue-pilot/db";
import {
  approvedGateCommit,
  decideImplementationApproval,
  decidePullRequestApproval,
  decideTransition,
  gateRunsOfRound,
  invalidTransitionMessage,
  OPEN_PULL_REQUEST_STATES,
  redactSecrets,
} from "@issue-pilot/domain";
import {
  isIntegrationError,
  type GitProvider,
  type PullRequest as ProviderPullRequest,
} from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { EventActor } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { CommentOutbox } from "../feedback/comment-outbox.js";
import { pendingFeedbackApplications } from "../feedback/presenter.js";
import { integrationUnavailable } from "../integrations/provider-messages.js";
import { GithubAccessService } from "../projects/github-access.service.js";
import { findExecutableIssue, findVisibleIssue, presentIssue } from "../workflow/issue-access.js";
import { toGateRun } from "../workflow/mappers.js";
import { toPullRequest } from "./mappers.js";

const invalidTransition = (from: IssueRow["state"], to: IssueRow["state"]) =>
  ApiError.conflict(invalidTransitionMessage(from, to), "INVALID_TRANSITION");

const stale = (current: number) =>
  ApiError.conflict(SPEC_MESSAGES.staleOnApprove(current), "STALE_SPEC_VERSION");

const redact = (text: string) => redactSecrets(text).text;
const redactOrNull = (text: string | null | undefined) => (text ? redact(text) : null);

/** A aprovação do checkpoint 2 vale no ciclo de gates em que foi dada. */
const isApproved = (issue: IssueRow) =>
  issue.implApprovedGateCycle !== null && issue.implApprovedGateCycle === issue.gateCycle;

/** Os resultados da última iteração do ciclo atual e o commit que os quatro aprovaram (nulo sem aprovação). */
async function gateRound(tx: Tx, issue: IssueRow) {
  const runs = await gateRunsRepo.listGateRuns(tx, issue.id, { cycle: issue.gateCycle });
  const round = { cycle: issue.gateCycle, iteration: issue.gateIteration };
  return { runs: gateRunsOfRound(runs, round), approvedCommitSha: approvedGateCommit(runs, round) };
}

export interface OpenedPullRequest {
  pullRequest: PullRequest;
  /** O PR aberto da tarefa foi reaproveitado (200); senão, um PR novo entrou na linha (201). */
  reused: boolean;
}

@Injectable()
export class PullRequestsService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
    private readonly github: GithubAccessService,
  ) {}

  /** GET /issues/{issueKey}/pull-request (getPullRequest). */
  async get(auth: UserAuth, issueKey: string): Promise<PullRequest> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findVisibleIssue(tx, auth, issueKey);
      const row = await pullRequestsRepo.findByIssue(tx, issue.id);
      if (!row) throw ApiError.notFound();
      return toPullRequest(row);
    });
  }

  /** GET /issues/{issueKey}/pull-request/context (getPullRequestContext; MCP `get_pull_request_context`). */
  async context(auth: UserAuth, issueKey: string): Promise<PullRequestContext> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findExecutableIssue(tx, auth, issueKey);
      const spec = await specsRepo.findSpecByIssue(tx, issue.id);
      if (!spec) throw ApiError.conflict(FEEDBACK_MESSAGES.noSpec(issue.externalKey));
      const repository = await this.specRepository(tx, issue, spec.current.repositoryId);
      const { runs, approvedCommitSha } = await gateRound(tx, issue);
      const company = await companyProfilesRepo.findCompanyProfile(tx);
      const project = await projectProfilesRepo.findProjectProfile(tx, issue.projectId);
      const pullRequest = await pullRequestsRepo.findByIssue(tx, issue.id);
      const presented = await presentIssue(tx, issue);
      return {
        // Textos do tenant passam pela varredura de segredos antes de ir ao modelo do dev.
        issue: { ...presented, title: redact(presented.title) },
        approved: isApproved(issue),
        approvedCommitSha,
        branchName: issue.branchName,
        baseBranch: repository.defaultBranch,
        repository: { id: repository.id, fullName: repository.fullName },
        prStandard: redactOrNull(company?.prStandard),
        prConvention: redactOrNull(project?.prConvention),
        specVersion: spec.spec.currentVersion,
        acceptanceCriteria: spec.current.acceptanceCriteria.map((criterion) => ({
          code: criterion.code,
          text: redact(criterion.text),
        })),
        gateRuns: runs.map(toGateRun),
        pullRequest: pullRequest ? toPullRequest(pullRequest) : null,
      };
    });
  }

  /** POST /issues/{issueKey}/approvals com `implementation` (checkpoint 2): registra a aprovação, sem transição. */
  async approveImplementation(
    auth: UserAuth,
    issueKey: string,
    input: ApprovalInput,
  ): Promise<Issue> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await findExecutableIssue(tx, auth, issueKey);
      const issue = (await issuesRepo.findById(tx, found.id, { lock: "update" })) ?? found;
      const spec = await specsRepo.findSpecByIssue(tx, issue.id);
      const { approvedCommitSha } = await gateRound(tx, issue);
      const decision = decideImplementationApproval({
        state: issue.state,
        currentVersion: spec?.spec.currentVersion ?? null,
        specVersion: input.specVersion,
        approvedCommitSha,
        // Aprovar faria o feedback liberado perder a vez sem aviso (P7).
        feedbackPending: (await pendingFeedbackApplications(tx, issue)).length > 0,
        alreadyApproved: isApproved(issue),
      });
      if (!decision.ok) {
        if (decision.error === "stale") throw stale(decision.currentVersion);
        if (decision.error === "feedback_pending") {
          throw ApiError.conflict(PR_MESSAGES.feedbackNotApplied(issue.externalKey));
        }
        throw invalidTransition(issue.state, "pr_draft");
      }
      if (decision.alreadyApproved) return presentIssue(tx, issue);
      const row = await issuesRepo.approveImplementation(tx, issue);
      if (!row) throw invalidTransition(issue.state, "pr_draft");
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "checkpoint.approved",
        // Quem aprova um checkpoint é sempre a pessoa, mesmo quando a chamada traz o header de um agente.
        actorType: "user",
        actorId: auth.userId,
        projectId: issue.projectId,
        issueId: issue.id,
        specVersion: input.specVersion,
        payload: {
          checkpoint: input.checkpoint,
          approverId: auth.userId,
          commitSha: approvedCommitSha,
        },
      });
      return presentIssue(tx, row);
    });
  }

  /** POST /issues/{issueKey}/pull-request (openPullRequest; MCP `open_pull_request`). */
  async open(
    auth: UserAuth,
    issueKey: string,
    input: PullRequestInput,
  ): Promise<OpenedPullRequest> {
    // As recusas baratas, antes de qualquer chamada ao GitHub.
    const prepared = await this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findExecutableIssue(tx, auth, issueKey);
      const key = issue.externalKey;
      const existing = await pullRequestsRepo.findByIssue(tx, issue.id);
      if (issue.state !== "impl_review") {
        throw ApiError.conflict(
          existing && existing.state !== "closed"
            ? PR_MESSAGES.alreadyExists(existing.url)
            : PR_MESSAGES.notInCheckpoint2,
          "INVALID_TRANSITION",
        );
      }
      if (!isApproved(issue)) throw ApiError.conflict(PR_MESSAGES.approveFirst(key));
      // Feedback liberado depois da aprovação (a abertura anterior falhou e o dev enviou um): abrir o PR o
      // faria perder a vez sem aviso, como na aprovação (P7).
      if ((await pendingFeedbackApplications(tx, issue)).length > 0) {
        throw ApiError.conflict(PR_MESSAGES.feedbackNotApplied(key));
      }
      if (!titleHasIssueKey(input.title, key)) {
        const message = PR_MESSAGES.openFailed(PR_MESSAGES.reasons.titleWithoutKey(key), key);
        throw ApiError.validation(message, [{ field: "title", message }]);
      }
      if (!issue.branchName || input.headBranch !== issue.branchName) {
        throw ApiError.conflict(
          PR_MESSAGES.openFailed(PR_MESSAGES.reasons.wrongBranch(issue.branchName ?? ""), key),
        );
      }
      const spec = await specsRepo.findSpecByIssue(tx, issue.id);
      const { approvedCommitSha } = await gateRound(tx, issue);
      if (!spec || !approvedCommitSha) throw invalidTransition(issue.state, "pr_draft");
      const repository = await this.specRepository(tx, issue, spec.current.repositoryId);
      return { issue, existing, repository, approvedCommitSha };
    });
    const { issue, existing, repository, approvedCommitSha } = prepared;
    const key = issue.externalKey;
    const branch = issue.branchName!;
    const title = redact(input.title);
    const body = redact(input.body);

    const failed = (reason: string) => PR_MESSAGES.openFailed(reason, key);
    const { remote, reused } = await this.provider(auth.tenantId, failed, async (git) => {
      // A garantia real dos gates: o que está publicado é o commit que eles avaliaram.
      const head = await git.getBranchHead(repository.fullName, branch).catch((error: unknown) => {
        if (isIntegrationError(error, "not_found")) return null;
        throw error;
      });
      if (head !== approvedCommitSha) {
        throw ApiError.conflict(failed(PR_MESSAGES.reasons.remoteHeadMismatch));
      }
      // O PR aberto da tarefa (volta após mudanças pedidas) é reaproveitado.
      if (existing && OPEN_PULL_REQUEST_STATES.includes(existing.state)) {
        const current = await git.getPullRequest(repository.fullName, existing.number);
        if (current.state === "open") {
          return {
            remote: await this.refresh(git, repository, current, title, body),
            reused: true,
          };
        }
      }
      // Sem PR, ou com o anterior fechado. Se uma tentativa anterior chegou a abrir o PR no GitHub e a
      // gravação não terminou, ele é adotado: o GitHub recusaria outro PR da mesma branch.
      const orphan = await git.findOpenPullRequest(repository.fullName, branch);
      if (orphan) {
        return { remote: await this.refresh(git, repository, orphan, title, body), reused: false };
      }
      const opened = await git.openPullRequest(repository.fullName, {
        title,
        body,
        head: branch,
        base: repository.defaultBranch,
        // D7: sempre draft no MVP.
        draft: true,
      });
      return { remote: opened, reused: false };
    });

    const actor: EventActor = { actorType: "user", actorId: auth.userId };
    const outbox = new CommentOutbox(this.queue, {
      tenantId: auth.tenantId,
      id: issue.id,
      projectId: issue.projectId,
    });
    try {
      const saved = await this.db.withTenant(auth.tenantId, async (tx) => {
        // Com a linha travada: a tarefa pode ter saído do checkpoint durante as chamadas ao GitHub.
        const locked = await issuesRepo.findById(tx, issue.id, { lock: "update" });
        if (!locked || locked.state !== "impl_review" || !isApproved(locked)) {
          throw invalidTransition(locked?.state ?? issue.state, "pr_draft");
        }
        // Conferido de novo com a linha travada: o feedback pode ter chegado durante as chamadas ao GitHub.
        if ((await pendingFeedbackApplications(tx, locked)).length > 0) {
          throw ApiError.conflict(PR_MESSAGES.feedbackNotApplied(key));
        }
        const decision = decideTransition({
          from: locked.state,
          to: "pr_draft",
          actor: { type: "user" },
        });
        if (!decision.ok) throw invalidTransition(locked.state, "pr_draft");
        const row = await pullRequestsRepo.saveForIssue(tx, {
          id: existing?.id ?? uuidv7(),
          tenantId: auth.tenantId,
          issueId: locked.id,
          repositoryId: repository.id,
          externalId: remote.id,
          number: remote.number,
          url: remote.url,
          headBranch: remote.head,
          baseBranch: remote.base,
        });
        await appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: reused ? "pull_request.reused" : "pull_request.opened",
          ...actor,
          projectId: locked.projectId,
          issueId: locked.id,
          // Nunca o título nem a descrição.
          payload: {
            pullRequestId: row.id,
            number: row.number,
            repositoryId: repository.id,
            commitSha: approvedCommitSha,
          },
        });
        // O link do PR no tracker, uma vez por PR: o reaproveitado já foi anunciado.
        if (!reused) {
          await outbox.add(tx, {
            reason: "pull_request",
            actor,
            body: PR_MESSAGES.trackerComment(row.url),
          });
        }
        const moved = await issuesRepo.applyTransition(tx, {
          issue: locked,
          to: "pr_draft",
          effects: decision.effects,
          actor,
          payload: { trigger: "checkpoint", checkpoint: "implementation", pullRequestId: row.id },
        });
        if (!moved) throw invalidTransition(locked.state, "pr_draft");
        return row;
      });
      // Depois do commit: o status e as labels do Jira seguem o mapeamento do tenant (worker).
      await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: issue.id });
      return { pullRequest: toPullRequest(saved), reused };
    } catch (error) {
      await outbox.cancel();
      throw error;
    }
  }

  /** POST /issues/{issueKey}/approvals com `pull_request` (checkpoint 3): o PR fica pronto para revisão. */
  async approvePullRequest(auth: UserAuth, issueKey: string, input: ApprovalInput): Promise<Issue> {
    const read = (tx: Tx, issue: IssueRow) =>
      Promise.all([
        specsRepo.findSpecByIssue(tx, issue.id),
        pullRequestsRepo.findByIssue(tx, issue.id),
        gateRound(tx, issue),
      ]);
    const decide = (
      issue: IssueRow,
      state: Awaited<ReturnType<typeof read>>,
      headSha: string | null,
    ) => {
      const [spec, pullRequest, round] = state;
      const decision = decidePullRequestApproval({
        state: issue.state,
        currentVersion: spec?.spec.currentVersion ?? null,
        specVersion: input.specVersion,
        pullRequestState: pullRequest?.state ?? null,
        approvedCommitSha: round.approvedCommitSha,
        headSha,
      });
      if (decision.ok) return;
      if (decision.error === "stale") throw stale(decision.currentVersion);
      if (decision.error === "unevaluated_commits") {
        throw ApiError.conflict(PR_MESSAGES.unevaluatedCommits);
      }
      throw invalidTransition(issue.state, "in_code_review");
    };

    const prepared = await this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findExecutableIssue(tx, auth, issueKey);
      const state = await read(tx, issue);
      // Estado, PR e versão antes do GitHub; o head entra depois de lido.
      decide(issue, state, state[2].approvedCommitSha ?? "");
      const [, pullRequest] = state;
      const repository = await repositoriesRepo.findRepository(tx, pullRequest!.repositoryId);
      if (!repository) throw invalidTransition(issue.state, "in_code_review");
      return { issue, pullRequest: pullRequest!, repository };
    });
    const { issue, pullRequest, repository } = prepared;
    const failed = (reason: string) => PR_MESSAGES.readyFailed(reason, issue.externalKey);

    await this.provider(auth.tenantId, failed, async (git) => {
      const head = await git
        .getBranchHead(repository.fullName, pullRequest.headBranch)
        .catch((error: unknown) => {
          if (isIntegrationError(error, "not_found")) return null;
          throw error;
        });
      const state = await this.db.withTenant(auth.tenantId, (tx) => read(tx, issue));
      decide(issue, state, head);
      await git.markReadyForReview(repository.fullName, pullRequest.number);
    });

    const actor: EventActor = { actorType: "user", actorId: auth.userId };
    const approved = await this.db.withTenant(auth.tenantId, async (tx) => {
      const locked = await issuesRepo.findById(tx, issue.id, { lock: "update" });
      const transition = locked
        ? decideTransition({ from: locked.state, to: "in_code_review", actor: { type: "user" } })
        : null;
      if (!locked || !transition?.ok) {
        throw invalidTransition(locked?.state ?? issue.state, "in_code_review");
      }
      const row = await pullRequestsRepo.findByIssue(tx, locked.id, { lock: "update" });
      // O PR foi fechado ou mergeado enquanto o GitHub respondia: o webhook decide o resto.
      if (!row || !OPEN_PULL_REQUEST_STATES.includes(row.state)) {
        throw invalidTransition(locked.state, "in_code_review");
      }
      await pullRequestsRepo.setState(tx, row.id, "ready_for_review");
      const base = {
        tenantId: auth.tenantId,
        ...actor,
        projectId: locked.projectId,
        issueId: locked.id,
      };
      await appendEvent(tx, {
        ...base,
        eventType: "pull_request.ready_for_review",
        payload: { pullRequestId: row.id, number: row.number },
      });
      const moved = await issuesRepo.applyTransition(tx, {
        issue: locked,
        to: "in_code_review",
        effects: transition.effects,
        actor,
        payload: { trigger: "checkpoint", checkpoint: input.checkpoint, pullRequestId: row.id },
      });
      if (!moved) throw invalidTransition(locked.state, "in_code_review");
      await appendEvent(tx, {
        ...base,
        eventType: "checkpoint.approved",
        specVersion: input.specVersion,
        payload: { checkpoint: input.checkpoint, approverId: auth.userId },
      });
      return presentIssue(tx, moved);
    });
    await this.queue.enqueueSync({ tenantId: auth.tenantId, issueId: issue.id });
    return approved;
  }

  /** O repositório para o qual a spec foi escrita: é nele que o PR é aberto. */
  private async specRepository(
    tx: Tx,
    issue: IssueRow,
    repositoryId: string,
  ): Promise<RepositoryRow> {
    const repository = await repositoriesRepo.findRepository(tx, repositoryId);
    if (!repository || repository.projectId !== issue.projectId) {
      throw ApiError.conflict(SPEC_MESSAGES.repositoryOfAnotherProject(issue.externalKey));
    }
    return repository;
  }

  /** O PR aberto com o título e a descrição novos, de volta a draft. */
  private async refresh(
    git: GitProvider,
    repository: RepositoryRow,
    pullRequest: ProviderPullRequest,
    title: string,
    body: string,
  ): Promise<ProviderPullRequest> {
    await git.updatePullRequest(repository.fullName, pullRequest.number, { title, body });
    await git.convertToDraft(repository.fullName, pullRequest.number);
    return { ...pullRequest, draft: true };
  }

  /**
   * Chamadas ao GitHub da instalação do tenant. GitHub desconectado, fora do ar ou recusando → 424 com o texto
   * da falha (a mensagem do adapter nunca vai para a resposta); a tarefa fica como estava.
   */
  private async provider<T>(
    tenantId: string,
    failed: (reason: string) => string,
    use: (git: GitProvider) => Promise<T>,
  ): Promise<T> {
    const unavailable = () => integrationUnavailable(failed(PR_MESSAGES.reasons.providerRefused));
    const git = await this.github.git(tenantId).catch((error: unknown) => {
      if (error instanceof ApiError) throw unavailable();
      throw error;
    });
    try {
      return await use(git);
    } catch (error) {
      if (isIntegrationError(error)) throw unavailable();
      throw error;
    }
  }
}
