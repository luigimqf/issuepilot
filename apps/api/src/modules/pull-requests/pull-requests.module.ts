import { Module } from "@nestjs/common";
import { ProjectsModule } from "../projects/projects.module.js";
import { SpecsModule } from "../specs/specs.module.js";
import { PullRequestsController } from "./pull-requests.controller.js";
import { PullRequestsService } from "./pull-requests.service.js";

/**
 * Módulo `pull-requests` (feature 014, ADR-0018): a rota de aprovação dos três checkpoints (o do plano continua
 * no `SpecsService`), a aprovação da implementação, a abertura e o reaproveitamento do PR draft e o checkpoint 3.
 * Os eventos do PR (merge, fechamento, revisão) chegam pelo webhook do GitHub e são decididos no worker.
 */
@Module({
  imports: [SpecsModule, ProjectsModule],
  controllers: [PullRequestsController],
  providers: [PullRequestsService],
})
export class PullRequestsModule {}
