// Consulta de tarefas e revalidação da Definition of Ready (RF-015, RF-016; feature 010).
// A leitura sai sempre do banco, limitada aos projetos em que o usuário tem algum papel. Quem lê o issue
// tracker e decide a entrada na pipeline é o worker (ADR-0013): a API só pede (`WorkflowQueue.run…`), espera
// por um prazo curto e lê o que ele gravou.
import { Inject, Injectable } from "@nestjs/common";
import {
  CHECKPOINT_BY_STATE,
  ISSUE_INTAKE_MESSAGES,
  issueNextStep,
  type Issue,
  type IssueDetail,
  type IssueList,
  type IssueStatus,
  type ListIssuesQuery,
} from "@issue-pilot/contracts";
import {
  identityRepo,
  issuesRepo,
  repositoriesRepo,
  type DbClient,
  type IssueRow,
  type Tx,
} from "@issue-pilot/db";
import { can, type EffectivePermission } from "@issue-pilot/domain";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, WORKFLOW_QUEUE } from "../../infra/tokens.js";
import { ConfigHealthService } from "../config-health/config-health.service.js";
import { toUser } from "../identity/mappers.js";
import { toIssue } from "./mappers.js";

/** Estados em que a tarefa editada no tracker é revalidada. */
const REVALIDABLE: ReadonlyArray<IssueRow["state"]> = ["needs_info", "ready"];

/** Projetos que o usuário enxerga: `null` = todos (alguma atribuição no tenant inteiro). */
function visibleProjectIds(permissions: readonly EffectivePermission[]): string[] | null {
  if (permissions.some((permission) => permission.projectId === null)) return null;
  return [...new Set(permissions.map((permission) => permission.projectId!))];
}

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
      return {
        data: rows.map((row) => toIssue(row, assignees.get(row.assigneeUserId ?? "") ?? null)),
        meta: { page: query.page, pageSize: query.pageSize, total },
        sync: { status: sync.status },
      };
    });
  }

  /** GET /issues/{issueKey} (getIssue; `/issue-pilot:show`). */
  async detail(auth: UserAuth, issueKey: string): Promise<IssueDetail> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await this.findVisible(tx, auth, issueKey);
      // Spec, histórico de feedback e PR chegam com as features 011, 012 e 014.
      return { ...(await this.present(tx, issue)), spec: null, feedback: [], pullRequest: null };
    });
  }

  /** GET /issues/{issueKey}/status (getIssueStatus; `/issue-pilot:status`). */
  async status(auth: UserAuth, issueKey: string): Promise<IssueStatus> {
    const { issue, repositoryIds } = await this.db.withTenant(auth.tenantId, async (tx) => {
      const found = await this.findVisible(tx, auth, issueKey);
      const repositories = await repositoriesRepo.listByProject(tx, found.projectId);
      return { issue: found, repositoryIds: repositories.map((repository) => repository.id) };
    });
    // Só informa: quem recusa rodar com pendência bloqueante é o `spec` (011) e o `dev` (013).
    const blocking = (
      await Promise.all(
        repositoryIds.map((repositoryId) =>
          this.health.blockingChecks(auth.tenantId, repositoryId),
        ),
      )
    ).flat();
    return {
      key: issue.externalKey,
      state: issue.state,
      checkpoint: CHECKPOINT_BY_STATE[issue.state]?.checkpoint ?? null,
      gateIteration: issue.gateIteration,
      gateIterationLimit: auth.tenant.gateIterationLimit,
      // Gates pendentes e últimas execuções chegam com a feature 013.
      pendingGates: [],
      lastGateRuns: [],
      nextStep: issueNextStep({
        key: issue.externalKey,
        state: issue.state,
        type: issue.issueType,
        dorResult: issue.dorResult,
        dorMissingFields: issue.dorMissingFields,
      }),
      notices: issue.externalSyncStatus === "pending" ? [ISSUE_INTAKE_MESSAGES.syncPending] : [],
      blockingHealthChecks: blocking,
    };
  }

  /** POST /issues/{issueKey}/dor-validation (validateIssueReadiness). */
  async revalidate(auth: UserAuth, issueKey: string): Promise<Issue> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const issue = await this.findVisible(tx, auth, issueKey);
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
      this.present(tx, await this.findVisible(tx, auth, issueKey)),
    );
  }

  /** A tarefa pela chave, se estiver num projeto que o usuário enxerga; senão, 404. */
  private async findVisible(tx: Tx, auth: UserAuth, issueKey: string): Promise<IssueRow> {
    const issue = await issuesRepo.findVisibleByKey(
      tx,
      issueKey,
      visibleProjectIds(auth.permissions),
    );
    if (!issue) throw ApiError.notFound(ISSUE_INTAKE_MESSAGES.notFound);
    return issue;
  }

  private async present(tx: Tx, issue: IssueRow): Promise<Issue> {
    const assignee = issue.assigneeUserId
      ? await identityRepo.findUserById(tx, issue.assigneeUserId)
      : null;
    return toIssue(issue, assignee ? toUser(assignee) : null);
  }
}
