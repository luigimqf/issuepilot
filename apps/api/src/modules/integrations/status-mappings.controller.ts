import { Body, Controller, Get, Put, Query } from "@nestjs/common";
import {
  issueTrackerStatusesQuerySchema,
  statusMappingsPutInputSchema,
  statusMappingsQuerySchema,
  type IssueTrackerStatus,
  type StatusMapping,
  type StatusMappingsPut,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { StatusMappingsService } from "./status-mappings.service.js";

@Controller()
export class StatusMappingsController {
  constructor(private readonly mappings: StatusMappingsService) {}

  /** GET /integrations/issue-tracker/statuses (listIssueTrackerStatuses). */
  @Get("integrations/issue-tracker/statuses")
  @RequirePermission("status_mappings.manage")
  async statuses(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(issueTrackerStatusesQuerySchema)) query: { projectKey?: string },
  ): Promise<{ data: IssueTrackerStatus[] }> {
    const statuses = await this.mappings.listStatuses(auth, query.projectKey);
    return {
      data: statuses.map(({ id, name, project }) => ({
        id,
        name,
        // Status de um só projeto do Jira: a tela mostra de qual (o site pode ter nomes repetidos).
        ...(project ? { projectKey: project.key, projectName: project.name } : {}),
      })),
    };
  }

  /** GET /status-mappings (listStatusMappings): qualquer usuário do tenant. */
  @Get("status-mappings")
  async list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(statusMappingsQuerySchema)) query: { projectId?: string },
  ): Promise<{ data: StatusMapping[] }> {
    return { data: await this.mappings.list(auth, query.projectId ?? null) };
  }

  /** PUT /status-mappings (putStatusMappings). */
  @Put("status-mappings")
  @RequirePermission("status_mappings.manage")
  async replace(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(statusMappingsPutInputSchema)) input: StatusMappingsPut,
  ): Promise<{ data: StatusMapping[] }> {
    return { data: await this.mappings.replace(auth, input) };
  }
}
