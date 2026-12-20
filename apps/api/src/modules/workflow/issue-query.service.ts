// Consulta de tarefas e revalidação da Definition of Ready (RF-015, RF-016; feature 010).
// A leitura sai sempre do banco, limitada aos projetos em que o usuário tem algum papel. Quem lê o issue
// tracker e decide a entrada na pipeline é o worker (ADR-0013): a API só pede (`WorkflowQueue.run…`), espera
// por um prazo curto e lê o que ele gravou.
import { Inject, Injectable } from "@nestjs/common";
import {
  CHECKPOINT_BY_STATE,
  feedbackStatusNotices,
  ISSUE_INTAKE_MESSAGES,
  issueNextStep,
  pullRequestStatusNotices,
  type Issue,
  type IssueDetail,
  type IssueList,
  type IssueStatus,
  type ListIssuesQuery,
} from "@issue-pilot/contracts";
import {
  feedbacksRepo,
  gateRunsRepo,
  identityRepo,
  issuesRepo,
  pullRequestsRepo,
  specsRepo,
  type DbClient,
  type IssueRow,
} from "@issue-pilot/db";
import { can, pendingGates } from "@issue-pilot/domain";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { ConfigHealthService } from "../config-health/config-health.service.js";
import { presentFeedbacks } from "../feedback/presenter.js";
import { toUser } from "../identity/mappers.js";
import { toPullRequest } from "../pull-requests/mappers.js";
import { toSpec } from "../specs/mappers.js";
import { findVisibleIssue, presentIssue, visibleProjectIds } from "./issue-access.js";
import { editedSinceSpec, toGateRun, toIssue } from "./mappers.js";

/** Estados em que a tarefa editada no tracker é revalidada. */
const REVALIDABLE: ReadonlyArray<IssueRow["state"]> = ["needs_info", "ready"];

@Injectable()
export class IssueQueryService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
    private readonly health: ConfigHealthService,
  ) {}

  /** GET /issues (listIssues; MCP `list_issues`). */
  async list(auth: UserAuth, query: ListIssuesQuery): Promise<IssueList> {
    const mine = query.assignee === "me";
    // Importação sob demanda: as tarefas do dev no tracker entram na pipeline e as que estão em
    // `needs_info`/`ready` são revalidadas. A lista sai do banco de qualquer jeito. Só na primeira página:
    // quem pagina não refaz a leitura do tracker a cada página.
    const sync =
      mine && query.page === 1
        ? await this.queue.runAssignedIntake({ tenantId: auth.tenantId, userId: auth.userId })
        : { status: "skipped" as const };
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { rows, total } = await issuesRepo.listIssues(tx, {
        projectIds: visibleProjectIds(auth.permissions),
        projectId: query.projectId,
        assigneeUserId: mine ? auth.userId : undefined,
        states: query.state,
        types: query.type,
        page: query.page,
        pageSize: query.pageSize,
      });
      // Os responsáveis numa consulta só.
      const assigneeIds = [...new Set(rows.flatMap((row) => row.assigneeUserId ?? []))];
      const assignees = new Map(
        (await identityRepo.listUsersByIds(tx, assigneeIds)).map((user) => [user.id, toUser(user)]),
      );
      // E a versão atual da spec de cada tarefa (para `externallyUpdatedSinceSpec`).
      const specs = await specsRepo.currentVersionsByIssue(
        tx,
        rows.map((row) => row.id),
      );
      return {
        data: rows.map((row) =>
          toIssue(row, assignees.get(row.assigneeUserId ?? "") ?? null, specs.get(row.id) ?? null),
        ),
        meta: { page: query.page, pageSize: query.pageSize, total },
        sync: { status: sync.status },
      };
    });
  }

  /** GET /issues/{issueKey} (getIssue; `/issue-pilot:show`). */
  async detail(auth: UserAuth, issueKey: string): Promise<IssueDetail> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findVisibleIssue(tx, auth, issueKey);
      const spec = await specsRepo.findSpecByIssue(tx, issue.id);
      const feedback = await feedbacksRepo.listFeedbackByIssue(tx, issue.id);
      const pullRequest = await pullRequestsRepo.findByIssue(tx, issue.id);
      return {
        ...(await presentIssue(tx, issue)),
        spec: spec ? toSpec(issue.externalKey, spec) : null,
        feedback: await presentFeedbacks(tx, issue, feedback),
        pullRequest: pullRequest ? toPullRequest(pullRequest) : null,
      };
    });
  }

  /** GET /issues/{issueKey}/status (getIssueStatus; `/issue-pilot:status`). */
  async status(auth: UserAuth, issueKey: string): Promise<IssueStatus> {
    const { issue, spec, latestFeedback, gateRuns, pullRequest } = await this.db.withTenant(
      auth.tenantId,
      async (tx) => {
        const found = await findVisibleIssue(tx, auth, issueKey);
        const current = await specsRepo.currentVersionsByIssue(tx, [found.id]);
        // Os avisos de override e de mudança de escopo vêm do feedback mais recente (feature 012).
        const [latest] = await feedbacksRepo.listFeedbackByIssue(tx, found.id);
        const [presented] = latest ? await presentFeedbacks(tx, found, [latest]) : [];
        return {
          issue: found,
          spec: current.get(found.id) ?? null,
          latestFeedback: presented ?? null,
          gateRuns: await gateRunsRepo.listGateRuns(tx, found.id, { cycle: found.gateCycle }),
          pullRequest: await pullRequestsRepo.findByIssue(tx, found.id),
        };
      },
    );
    const notices: string[] = [];
    if (issue.externalSyncStatus === "pending") notices.push(ISSUE_INTAKE_MESSAGES.syncPending);
    // A tarefa foi editada no Jira depois da versão atual da spec (feature 011): o estado não muda.
    if (spec && editedSinceSpec(issue, spec)) {
      notices.push(ISSUE_INTAKE_MESSAGES.editedAfterSpec(spec.version));
    }
    notices.push(
      ...feedbackStatusNotices({
        key: issue.externalKey,
        state: issue.state,
        latest: latestFeedback,
        pullRequestState: pullRequest?.state ?? null,
      }),
      // Revisão que não virou feedback e PR fechado fora da revisão (feature 014).
      ...pullRequestStatusNotices({
        state: issue.state,
        pullRequest: pullRequest ? toPullRequest(pullRequest) : null,
      }),
    );
    // Só informa: quem recusa rodar com pendência bloqueante é o `spec` (011) e o `dev` (013). É a saúde do
    // projeto inteiro: os itens do tenant e do projeto uma vez, os de cada repositório com o id dele.
    const blocking = await this.health.blockingChecksForProject(auth.tenantId, issue.projectId);
    return {
      key: issue.externalKey,
      state: issue.state,
      checkpoint: CHECKPOINT_BY_STATE[issue.state]?.checkpoint ?? null,
      gateIteration: issue.gateIteration,
      gateIterationLimit: auth.tenant.gateIterationLimit,
      branchName: issue.branchName,
      // Só com os gates abertos há o que esperar; as execuções são as do ciclo atual (feature 013).
      pendingGates:
        issue.state === "quality_check"
          ? pendingGates(gateRuns, { cycle: issue.gateCycle, iteration: issue.gateIteration })
          : [],
      lastGateRuns: gateRuns.map(toGateRun),
      nextStep: issueNextStep(
        {
          key: issue.externalKey,
          state: issue.state,
          type: issue.issueType,
          dorResult: issue.dorResult,
          dorMissingFields: issue.dorMissingFields,
        },
        {
          pullRequestUrl: pullRequest?.url ?? null,
          pullRequestClosed: pullRequest?.state === "closed",
          pullRequestChangesRequested: pullRequest?.state === "changes_requested",
        },
      ),
      notices,
      blockingHealthChecks: blocking,
    };
  }

  /** POST /issues/{issueKey}/dor-validation (validateIssueReadiness). */
  async revalidate(auth: UserAuth, issueKey: string): Promise<Issue> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await findVisibleIssue(tx, auth, issueKey);
      if (!can(auth.permissions, "pipeline.execute", issue.projectId)) throw ApiError.forbidden();
      if (!REVALIDABLE.includes(issue.state)) {
        throw ApiError.conflict(ISSUE_INTAKE_MESSAGES.notRevalidable);
      }
    });
    const result = await this.queue.runIssueIntake({ tenantId: auth.tenantId, issueKey });
    if (result.status !== "ok") {
      // Quem chamou pediu o resultado da validação, não o que já estava no banco.
      throw ApiError.serviceUnavailable(ISSUE_INTAKE_MESSAGES.revalidationUnavailable);
    }
    return this.db.withTenant(auth.tenantId, async (tx) =>
      presentIssue(tx, await findVisibleIssue(tx, auth, issueKey)),
    );
  }
}
