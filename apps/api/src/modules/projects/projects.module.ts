import { Module } from "@nestjs/common";
import { IntegrationsModule } from "../integrations/integrations.module.js";
import { ClaudeMdCheckService } from "./claude-md-check.service.js";
import { GithubAccessService } from "./github-access.service.js";
import { GithubWebhooksController } from "./github-webhooks.controller.js";
import { GithubWebhooksService } from "./github-webhooks.service.js";
import { ProjectProfileController } from "./project-profile.controller.js";
import { ProjectProfileService } from "./project-profile.service.js";
import { ProjectsController } from "./projects.controller.js";
import { ProjectsService } from "./projects.service.js";
import { RepositoriesController } from "./repositories.controller.js";
import { RepositoriesService } from "./repositories.service.js";
import { RepositoryProfileController } from "./repository-profile.controller.js";
import { RepositoryProfileService } from "./repository-profile.service.js";

/**
 * Módulo de domínio `projects` (specs/constitution.md §2; feature 003): projetos, repositórios vinculados e a
 * checagem do CLAUDE.md. Os perfis do projeto e do repositório (feature 004) também ficam aqui. Usa `integrations` para o GitHub e para a sincronização do webhook do Jira.
 */
@Module({
  imports: [IntegrationsModule],
  controllers: [
    ProjectsController,
    ProjectProfileController,
    RepositoriesController,
    RepositoryProfileController,
    GithubWebhooksController,
  ],
  providers: [
    ProjectsService,
    ProjectProfileService,
    RepositoriesService,
    RepositoryProfileService,
    ClaudeMdCheckService,
    GithubAccessService,
    GithubWebhooksService,
  ],
  exports: [ClaudeMdCheckService, GithubAccessService],
})
export class ProjectsModule {}
