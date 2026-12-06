import { Module } from "@nestjs/common";
import { IssueTemplatesController } from "./issue-templates.controller.js";
import { IssueTemplatesService } from "./issue-templates.service.js";

/** Módulo `issue-templates` (specs/constitution.md §2; feature 004): templates de tarefa por tipo (RF-008). */
@Module({
  controllers: [IssueTemplatesController],
  providers: [IssueTemplatesService],
  exports: [IssueTemplatesService],
})
export class IssueTemplatesModule {}
