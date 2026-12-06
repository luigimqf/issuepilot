import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from "@nestjs/common";
import {
  issueTemplateInputSchema,
  listIssueTemplatesQuerySchema,
  type IssueTemplate,
  type IssueTemplateInput,
  type ListIssueTemplatesQuery,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { IssueTemplatesService } from "./issue-templates.service.js";

// Nas escritas o escopo vem do corpo (POST) ou do template gravado (PUT, DELETE): o guard barra quem não tem
// `issue_templates.manage` em lugar nenhum e o service confere o escopo exato.
@Controller("issue-templates")
export class IssueTemplatesController {
  constructor(private readonly templates: IssueTemplatesService) {}

  /** GET /issue-templates (listIssueTemplates): padrão do tenant ou, com `projectId`, o efetivo do projeto. */
  @Get()
  async list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(listIssueTemplatesQuerySchema)) query: ListIssueTemplatesQuery,
  ): Promise<{ data: IssueTemplate[] }> {
    return { data: await this.templates.list(auth, query.projectId ?? null) };
  }

  /** POST /issue-templates (createIssueTemplate). */
  @Post()
  @HttpCode(201)
  @RequirePermission("issue_templates.manage", { anyScope: true })
  create(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(issueTemplateInputSchema)) input: IssueTemplateInput,
  ): Promise<IssueTemplate> {
    return this.templates.create(auth, input);
  }

  /** PUT /issue-templates/{templateId} (updateIssueTemplate). */
  @Put(":templateId")
  @RequirePermission("issue_templates.manage", { anyScope: true })
  update(
    @CurrentAuth() auth: UserAuth,
    @Param("templateId", uuidParam) templateId: string,
    @Body(new ZodPipe(issueTemplateInputSchema)) input: IssueTemplateInput,
  ): Promise<IssueTemplate> {
    return this.templates.update(auth, templateId, input);
  }

  /** DELETE /issue-templates/{templateId} (deleteIssueTemplate). */
  @Delete(":templateId")
  @HttpCode(204)
  @RequirePermission("issue_templates.manage", { anyScope: true })
  async remove(
    @CurrentAuth() auth: UserAuth,
    @Param("templateId", uuidParam) templateId: string,
  ): Promise<void> {
    await this.templates.remove(auth, templateId);
  }
}
