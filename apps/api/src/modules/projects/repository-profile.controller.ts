import { Body, Controller, Delete, Get, HttpCode, Param, Put } from "@nestjs/common";
import {
  repositoryProfileInputSchema,
  type RepositoryProfile,
  type RepositoryProfileInput,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { RepositoryProfileService } from "./repository-profile.service.js";

// Nas escritas o projeto vem do repositório gravado: o guard barra quem não tem `projects.manage` em lugar
// nenhum e o service confere a permissão no projeto do repositório.
@Controller("repositories/:repositoryId/profile")
export class RepositoryProfileController {
  constructor(private readonly profile: RepositoryProfileService) {}

  /** GET /repositories/{repositoryId}/profile (getRepositoryProfile): perfil técnico efetivo. */
  @Get()
  get(
    @CurrentAuth() auth: UserAuth,
    @Param("repositoryId", uuidParam) repositoryId: string,
  ): Promise<RepositoryProfile> {
    return this.profile.get(auth, repositoryId);
  }

  /** PUT /repositories/{repositoryId}/profile (putRepositoryProfile). */
  @Put()
  @RequirePermission("projects.manage", { anyScope: true })
  put(
    @CurrentAuth() auth: UserAuth,
    @Param("repositoryId", uuidParam) repositoryId: string,
    @Body(new ZodPipe(repositoryProfileInputSchema)) input: RepositoryProfileInput,
  ): Promise<RepositoryProfile> {
    return this.profile.replace(auth, repositoryId, input);
  }

  /** DELETE /repositories/{repositoryId}/profile (deleteRepositoryProfile): volta ao perfil do projeto. */
  @Delete()
  @HttpCode(204)
  @RequirePermission("projects.manage", { anyScope: true })
  async remove(
    @CurrentAuth() auth: UserAuth,
    @Param("repositoryId", uuidParam) repositoryId: string,
  ): Promise<void> {
    await this.profile.remove(auth, repositoryId);
  }
}
