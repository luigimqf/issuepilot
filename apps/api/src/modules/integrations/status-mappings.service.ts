// Mapeamento de status (spec 002, RF-006): padrão do tenant (project_id nulo) e sobreposição por projeto,
// resolvidos no domínio. O nome do status do Jira é gravado no save (`externalStatusName`), para a tela
// mostrar o nome mesmo sem consultar o Jira.
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  INTEGRATION_MESSAGES,
  type StatusMapping,
  type StatusMappingsPut,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  integrationsRepo,
  statusMappingsRepo,
  type DbClient,
  type StatusMappingRow,
} from "@issue-pilot/db";
import {
  normalizeLabels,
  resolveEffectiveMapping,
  validateStatusMappings,
  type StatusMappingEntry,
  type StatusMappingProblem,
} from "@issue-pilot/domain";
import { isIntegrationError, type TrackerStatus } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";
import { IntegrationCredentialsService } from "./integration-credentials.service.js";

const toEntry = (row: StatusMappingRow): StatusMappingEntry => ({
  state: row.state,
  externalStatus: row.externalStatus,
  externalStatusName: row.externalStatusName,
  labels: row.labels,
});

const jiraUnavailable = (message: string) => new ApiError(424, "INTEGRATION_UNAVAILABLE", message);

/** Textos da spec (Textos da interface) para cada problema do domínio. */
const PROBLEM_MESSAGES: Record<StatusMappingProblem, string> = {
  missing_status_and_label: INTEGRATION_MESSAGES.invalidMapping,
  invalid_label: INTEGRATION_MESSAGES.invalidLabel,
  too_many_labels: INTEGRATION_MESSAGES.tooManyLabels,
  duplicate_state: INTEGRATION_MESSAGES.duplicateState,
  incomplete_tenant_mapping: INTEGRATION_MESSAGES.incompleteTenantMapping,
};

@Injectable()
export class StatusMappingsService {
  private readonly logger = new Logger(StatusMappingsService.name);

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    private readonly credentials: IntegrationCredentialsService,
  ) {}

  /** Status do Jira conectado (de um projeto ou do site). */
  async listStatuses(auth: UserAuth, projectKey?: string): Promise<TrackerStatus[]> {
    const integration = await this.db.withTenant(auth.tenantId, (tx) =>
      integrationsRepo.findIntegrationByProvider(tx, "jira"),
    );
    if (!integration || integration.status === "disconnected") {
      throw jiraUnavailable("Conecte o Jira para escolher os status.");
    }
    try {
      const tracker = await this.credentials.issueTracker(auth.tenantId, integration);
      return await tracker.listStatuses(projectKey);
    } catch (error) {
      if (!isIntegrationError(error)) throw error;
      this.logger.warn(`Status do Jira indisponíveis: ${error.code}`);
      throw jiraUnavailable("Não foi possível acessar o Jira. Reconecte a integração.");
    }
  }

  /** GET /status-mappings: mapeamento efetivo do escopo, com a origem de cada estado. */
  async list(auth: UserAuth, projectId: string | null): Promise<StatusMapping[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      if (projectId && !(await statusMappingsRepo.projectExists(tx, projectId))) {
        throw ApiError.notFound("Projeto não encontrado.");
      }
      return this.effective(await statusMappingsRepo.listStatusMappings(tx, projectId), projectId);
    });
  }

  private effective(rows: StatusMappingRow[], projectId: string | null): StatusMapping[] {
    const tenant = rows.filter((r) => r.projectId === null).map(toEntry);
    const project = projectId ? rows.filter((r) => r.projectId === projectId).map(toEntry) : [];
    return resolveEffectiveMapping(tenant, project);
  }

  /** PUT /status-mappings: substitui as linhas do escopo e grava `status_mapping.updated`. */
  async replace(auth: UserAuth, input: StatusMappingsPut): Promise<StatusMapping[]> {
    const projectId = input.projectId ?? null;
    const entries: StatusMappingEntry[] = input.mappings.map((m) => ({
      state: m.state,
      externalStatus: (m.externalStatus ?? "").trim() || null,
      externalStatusName: null,
      labels: normalizeLabels(m.labels),
    }));
    // A borda já validou com as mensagens da spec; o domínio repete as regras antes de gravar.
    const [issue] = validateStatusMappings(entries, projectId ? "project" : "tenant");
    if (issue) {
      const message = PROBLEM_MESSAGES[issue.problem];
      const field = issue.index === null ? "mappings" : `mappings.${issue.index}`;
      throw ApiError.validation(message, [{ field, message }]);
    }

    const projectKey = await this.db.withTenant(auth.tenantId, async (tx) => {
      if (projectId && !(await statusMappingsRepo.projectExists(tx, projectId))) {
        throw ApiError.notFound("Projeto não encontrado.");
      }
      return projectId ? await statusMappingsRepo.projectIssueTrackerKey(tx, projectId) : null;
    });

    // Nome dos status escolhidos, lido do Jira fora da transação.
    if (entries.some((e) => e.externalStatus)) {
      const statuses = await this.listStatuses(auth, projectKey ?? undefined);
      const names = new Map(statuses.map((s) => [s.id, s.name]));
      for (const [index, entry] of entries.entries()) {
        if (!entry.externalStatus) continue;
        const name = names.get(entry.externalStatus);
        if (!name) {
          const message = "Status não encontrado no Jira.";
          throw ApiError.validation(message, [
            { field: `mappings.${index}.externalStatus`, message },
          ]);
        }
        entry.externalStatusName = name;
      }
    }

    return this.db.withTenant(auth.tenantId, async (tx) => {
      await statusMappingsRepo.replaceStatusMappings(
        tx,
        { tenantId: auth.tenantId, projectId },
        entries.map((e) => ({ id: uuidv7(), ...e })),
      );
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "status_mapping.updated",
        actorType: "user",
        actorId: auth.userId,
        projectId,
        payload: {
          scope: projectId ? "project" : "tenant",
          states: entries.map((e) => e.state),
        },
      });
      return this.effective(await statusMappingsRepo.listStatusMappings(tx, projectId), projectId);
    });
  }
}
