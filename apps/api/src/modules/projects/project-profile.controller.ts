import { Body, Controller, Get, Param, Put } from "@nestjs/common";
import {
  projectProfileInputSchema,
  type ProjectProfile,
  type ProjectProfileInput,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { ProjectProfileService } from "./project-profile.service.js";

@Controller("projects/:projectId/profile")
export class ProjectProfileController {
  constructor(private readonly profile: ProjectProfileService) {}

  /** GET /projects/{projectId}/profile (getProjectProfile): quem enxerga o projeto. */
  @Get()
  get(
    @CurrentAuth() auth: UserAuth,
    @Param("projectId", uuidParam) projectId: string,
  ): Promise<ProjectProfile> {
    return this.profile.get(auth, projectId);
  }

  /** PUT /projects/{projectId}/profile (putProjectProfile): `projects.manage` no tenant ou no projeto. */
  @Put()
  @RequirePermission("projects.manage", { projectParam: "projectId" })
  put(
    @CurrentAuth() auth: UserAuth,
    @Param("projectId", uuidParam) projectId: string,
    @Body(new ZodPipe(projectProfileInputSchema)) input: ProjectProfileInput,
  ): Promise<ProjectProfile> {
    return this.profile.replace(auth, projectId, input);
  }
}
