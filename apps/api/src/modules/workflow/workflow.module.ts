import { Module } from "@nestjs/common";
import { ConfigHealthModule } from "../config-health/config-health.module.js";
import { IssueQueryService } from "./issue-query.service.js";
import { IssuesController } from "./issues.controller.js";
import { JiraWebhooksController } from "./jira-webhooks.controller.js";
import { JiraWebhooksService } from "./jira-webhooks.service.js";
import { WorkflowService } from "./workflow.service.js";

/**
 * Módulo de domínio `workflow` (specs/constitution.md §2; feature 009): transições da tarefa pela máquina de
 * estados, comentários no issue tracker e o recebimento dos webhooks do Jira. A sincronização roda no worker.
 * Feature 010: consulta de tarefas e revalidação da Definition of Ready (a entrada também roda no worker).
 */
@Module({
  imports: [ConfigHealthModule],
  controllers: [IssuesController, JiraWebhooksController],
  providers: [WorkflowService, IssueQueryService, JiraWebhooksService],
  exports: [WorkflowService],
})
export class WorkflowModule {}
