import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import {
  availableGitRepositoriesQuerySchema,
  claudeMdCheckInputSchema,
  linkRepositoryInputSchema,
  resolveRepositoryQuerySchema,
  type ResolveRepositoryQuery,
  type AvailableGitRepository,
  type ClaudeMdCheck,
  type LinkRepositoryInput,
  type Repository,
} from "@issue-pilot/contracts";
import type { z } from "zod";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { RepositoriesService } from "./repositories.service.js";

@Controller()
export class RepositoriesController {
  constructor(private readonly repositories: RepositoriesService) {}

  /** GET /integrations/git/repositories (listAvailableGitRepositories): `projects.manage` em qualquer escopo. */
  @Get("integrations/git/repositories")
  listAvailable(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(availableGitRepositoriesQuerySchema))
    query: z.output<typeof availableGitRepositoriesQuerySchema>,
  ): Promise<{ data: AvailableGitRepository[] }> {
    return this.repositories.listAvailable(auth, query.q);
  }

  /** GET /projects/{projectId}/repositories (listProjectRepositories). */
  @Get("projects/:projectId/repositories")
  list(
    @CurrentAuth() auth: UserAuth,
    @Param("projectId", uuidParam) projectId: string,
  ): Promise<{ data: Repository[] }> {
    return this.repositories.listForProject(auth, projectId);
  }

  /** POST /projects/{projectId}/repositories (linkRepository). */
  @Post("projects/:projectId/repositories")
  @HttpCode(201)
  @RequirePermission("projects.manage", { projectParam: "projectId" })
  link(
    @CurrentAuth() auth: UserAuth,
    @Param("projectId", uuidParam) projectId: string,
    @Body(new ZodPipe(linkRepositoryInputSchema)) input: LinkRepositoryInput,
  ): Promise<Repository> {
    return this.repositories.link(auth, projectId, input.externalId);
  }

  /**
   * GET /repositories/resolve (resolveRepository): o remote `origin` do repositório local → repositório
   * vinculado. Declarada antes das rotas com `:repositoryId`.
   */
  @Get("repositories/resolve")
  resolve(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(resolveRepositoryQuerySchema)) query: ResolveRepositoryQuery,
  ): Promise<Repository> {
    return this.repositories.resolve(auth, query.remoteUrl);
  }

  /** DELETE /repositories/{repositoryId} (unlinkRepository): permissão no projeto do repositório. */
  @Delete("repositories/:repositoryId")
  @HttpCode(204)
  unlink(
    @CurrentAuth() auth: UserAuth,
    @Param("repositoryId", uuidParam) repositoryId: string,
  ): Promise<void> {
    return this.repositories.unlink(auth, repositoryId);
  }

  /**
   * POST /repositories/{repositoryId}/claude-md-check (checkClaudeMd). Sem `content`: o servidor lê do GitHub e
   * grava. Com `content` (plugin, feature 008): confere o conteúdo enviado, sem gravar.
   */
  @Post("repositories/:repositoryId/claude-md-check")
  @HttpCode(200)
  check(
    @CurrentAuth() auth: UserAuth,
    @Param("repositoryId", uuidParam) repositoryId: string,
    @Body(new ZodPipe(claudeMdCheckInputSchema)) input: z.output<typeof claudeMdCheckInputSchema>,
  ): Promise<ClaudeMdCheck> {
    if (input.content !== undefined) {
      return this.repositories.checkContent(auth, repositoryId, input.content, input.commitSha);
    }
    return this.repositories.check(auth, repositoryId);
  }
}
