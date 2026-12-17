import { Module } from "@nestjs/common";
import { ConfigHealthModule } from "../config-health/config-health.module.js";
import { GatesController } from "./gates.controller.js";
import { GatesService } from "./gates.service.js";
import { IssueQueryService } from "./issue-query.service.js";
import { IssuesController } from "./issues.controller.js";
import { JiraWebhooksController } from "./jira-webhooks.controller.js";
import { JiraWebhooksService } from "./jira-webhooks.service.js";
import { WorkflowService } from "./workflow.service.js";

/**
 * Módulo de domínio `workflow` (specs/constitution.md §2; feature 009): transições da tarefa pela máquina de
 * estados, comentários no issue tracker e o recebimento dos webhooks do Jira. A sincronização roda no worker.
 * Feature 010: consulta de tarefas e revalidação da Definition of Ready (a entrada também roda no worker).
 * Feature 013: registro dos quality gates e a decisão com os quatro resultados (ADR-0017).
 */
@Module({
  imports: [ConfigHealthModule],
  controllers: [IssuesController, GatesController, JiraWebhooksController],
  providers: [WorkflowService, GatesService, IssueQueryService, JiraWebhooksService],
  exports: [WorkflowService],
})
export class WorkflowModule {}
