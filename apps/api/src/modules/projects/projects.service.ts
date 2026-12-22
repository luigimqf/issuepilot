// Projetos (RF-004, feature 003): criar, listar por acesso, ver, editar, arquivar e desarquivar.
// Nome e chave do Jira são únicos por tenant, contando os arquivados (409 com os textos da spec).
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  PROJECT_MESSAGES,
  type ListProjectsQuery,
  type PageMeta,
  type Project,
  type ProjectInput,
  type ProjectUpdate,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  isUniqueViolation,
  projectsRepo,
  type DbClient,
  type Tx,
} from "@issue-pilot/db";
import {
  hasAccessToProject,
  planProjectUpdate,
  projectsVisibleTo,
  type ProjectEventType,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import { describeForLog } from "../../common/errors/error.filter.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";
import { JiraWebhookSyncService } from "../integrations/jira-webhook-sync.service.js";
import { toProject, toProjectWithRepositories } from "./mappers.js";

const NAME_CONSTRAINT = "projects_tenant_id_name_key";
const KEY_CONSTRAINT = "projects_tenant_id_issue_tracker_project_key_key";

/** Resultado de uma escrita: o projeto e se o filtro do webhook do Jira precisa ser refeito. */
export interface ProjectWriteResult {
  project: Project;
  syncJiraWebhook: boolean;
}

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    private readonly jiraWebhook: JiraWebhookSyncService,
  ) {}

  async list(
    auth: UserAuth,
    query: ListProjectsQuery,
  ): Promise<{ data: Project[]; meta: PageMeta }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { rows, total } = await projectsRepo.listProjects(tx, {
        projectIds: projectsVisibleTo(auth.permissions),
        includeArchived: query.includeArchived,
        page: query.page,
        pageSize: query.pageSize,
      });
      return {
        data: rows.map(toProjectWithRepositories),
        meta: { page: query.page, pageSize: query.pageSize, total },
      };
    });
  }

  /** Sem acesso ao projeto → 404, como projeto de outro tenant. */
  async get(auth: UserAuth, projectId: string): Promise<Project> {
    if (!hasAccessToProject(auth.permissions, projectId)) throw ApiError.notFound();
    const row = await this.db.withTenant(auth.tenantId, (tx) =>
      projectsRepo.findProject(tx, projectId),
    );
    if (!row) throw ApiError.notFound();
    return toProjectWithRepositories(row);
  }

  async create(auth: UserAuth, input: ProjectInput): Promise<ProjectWriteResult> {
    const key = input.issueTrackerProjectKey ?? null;
    const project = await this.uniqueGuard(auth.tenantId, key, () =>
      this.db.withTenant(auth.tenantId, async (tx) => {
        await this.assertUnique(tx, { name: input.name, key });
        const row = await projectsRepo.insertProject(tx, {
          id: uuidv7(),
          tenantId: auth.tenantId,
          name: input.name,
          issueTrackerProjectKey: key,
        });
        await this.event(tx, auth, "project.created", {
          projectId: row.id,
          name: row.name,
          issueTrackerProjectKey: key,
        });
        return toProject(row);
      }),
    );
    return this.afterCommit(auth.tenantId, { project, syncJiraWebhook: key !== null });
  }

  /** O guard já conferiu `projects.manage` no tenant ou no projeto (404 sem acesso). */
  async update(
    auth: UserAuth,
    projectId: string,
    input: ProjectUpdate,
  ): Promise<ProjectWriteResult> {
    const nextKey =
      input.issueTrackerProjectKey === undefined ? undefined : input.issueTrackerProjectKey;
    const result = await this.uniqueGuard(auth.tenantId, nextKey ?? null, () =>
      this.db.withTenant(auth.tenantId, async (tx) => {
        const current = await projectsRepo.findProject(tx, projectId);
        if (!current) throw ApiError.notFound();
        const plan = planProjectUpdate(
          {
            name: current.name,
            issueTrackerProjectKey: current.issueTrackerProjectKey,
            archived: current.archivedAt !== null,
          },
          { name: input.name, issueTrackerProjectKey: nextKey, archived: input.archived },
        );
        if (plan.events.length === 0) {
          return { project: toProjectWithRepositories(current), syncJiraWebhook: false };
        }
        await this.assertUnique(tx, {
          name: plan.changes.name,
          key: plan.changes.issueTrackerProjectKey ?? null,
          exceptId: projectId,
        });
        const updated = await projectsRepo.updateProject(tx, projectId, {
          ...(plan.changes.name !== undefined ? { name: plan.changes.name } : {}),
          ...(plan.changes.issueTrackerProjectKey !== undefined
            ? { issueTrackerProjectKey: plan.changes.issueTrackerProjectKey }
            : {}),
          ...(plan.changes.archived !== undefined
            ? { archivedAt: plan.changes.archived ? new Date() : null }
            : {}),
        });
        if (!updated) throw ApiError.notFound();
        for (const eventType of plan.events) {
          await this.event(
            tx,
            auth,
            eventType,
            eventType === "project.updated"
              ? {
                  projectId,
                  changes: {
                    ...(plan.changes.name !== undefined ? { name: plan.changes.name } : {}),
                    ...(plan.changes.issueTrackerProjectKey !== undefined
                      ? { issueTrackerProjectKey: plan.changes.issueTrackerProjectKey }
                      : {}),
                  },
                }
              : { projectId },
          );
        }
        return {
          project: toProject(updated, current.repositories),
          syncJiraWebhook: plan.syncJiraWebhook,
        };
      }),
    );
    return this.afterCommit(auth.tenantId, result);
  }

  /**
   * Depois do commit: refaz o webhook do Jira quando o conjunto de chaves mudou. Falha só é logada (sem a
   * mensagem do erro); a resposta não muda e a reconciliação diária do worker refaz.
   */
  private async afterCommit(
    tenantId: string,
    result: ProjectWriteResult,
  ): Promise<ProjectWriteResult> {
    if (result.syncJiraWebhook) {
      await this.jiraWebhook.sync(tenantId).catch((error: unknown) => {
        this.logger.warn(`Sincronização do webhook do Jira falhou: ${describeForLog(error)}`);
      });
    }
    return result;
  }

  /** Pré-checagem com as mensagens da spec (conta arquivados). */
  private async assertUnique(
    tx: Tx,
    values: { name?: string; key: string | null; exceptId?: string },
  ): Promise<void> {
    if (values.name !== undefined) {
      const sameName = await projectsRepo.findProjectByName(tx, values.name);
      if (sameName && sameName.id !== values.exceptId) {
        throw ApiError.conflict(PROJECT_MESSAGES.duplicateName);
      }
    }
    if (values.key !== null) {
      const sameKey = await projectsRepo.findProjectByKey(tx, values.key);
      if (sameKey && sameKey.id !== values.exceptId) {
        throw ApiError.conflict(PROJECT_MESSAGES.duplicateKey(sameKey.name));
      }
    }
  }

  /** Corrida entre a pré-checagem e o INSERT/UPDATE: o único do banco vira o mesmo 409. */
  private async uniqueGuard<T>(
    tenantId: string,
    key: string | null,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (isUniqueViolation(error, NAME_CONSTRAINT)) {
        throw ApiError.conflict(PROJECT_MESSAGES.duplicateName);
      }
      if (key !== null && isUniqueViolation(error, KEY_CONSTRAINT)) {
        const owner = await this.db.withTenant(tenantId, (tx) =>
          projectsRepo.findProjectByKey(tx, key),
        );
        throw ApiError.conflict(PROJECT_MESSAGES.duplicateKey(owner?.name ?? key));
      }
      throw error;
    }
  }

  /** O projeto vai na coluna e no payload: a auditoria filtra o escopo pela coluna (feature 015). */
  private event(
    tx: Tx,
    auth: UserAuth,
    eventType: ProjectEventType,
    payload: Record<string, unknown> & { projectId: string },
  ) {
    return appendEvent(tx, {
      tenantId: auth.tenantId,
      eventType,
      actorType: "user",
      actorId: auth.userId,
      projectId: payload.projectId,
      payload,
    });
  }
}
