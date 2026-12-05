import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from "@nestjs/common";
import {
  listProjectsQuerySchema,
  projectInputSchema,
  projectUpdateSchema,
  type ListProjectsQuery,
  type PageMeta,
  type Project,
  type ProjectInput,
  type ProjectUpdate,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { ProjectsService } from "./projects.service.js";

@Controller()
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  /** GET /projects (listProjects): filtrado por acesso. */
  @Get("projects")
  list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(listProjectsQuerySchema)) query: ListProjectsQuery,
  ): Promise<{ data: Project[]; meta: PageMeta }> {
    return this.projects.list(auth, query);
  }

  /** POST /projects (createProject): `projects.manage` no tenant inteiro. */
  @Post("projects")
  @HttpCode(201)
  @RequirePermission("projects.manage")
  async create(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(projectInputSchema)) input: ProjectInput,
  ): Promise<Project> {
    return (await this.projects.create(auth, input)).project;
  }

  /** GET /projects/{projectId} (getProject). */
  @Get("projects/:projectId")
  get(
    @CurrentAuth() auth: UserAuth,
    @Param("projectId", uuidParam) projectId: string,
  ): Promise<Project> {
    return this.projects.get(auth, projectId);
  }

  /** PATCH /projects/{projectId} (updateProject): `projects.manage` no tenant ou no projeto. */
  @Patch("projects/:projectId")
  @RequirePermission("projects.manage", { projectParam: "projectId" })
  async update(
    @CurrentAuth() auth: UserAuth,
    @Param("projectId", uuidParam) projectId: string,
    @Body(new ZodPipe(projectUpdateSchema)) input: ProjectUpdate,
  ): Promise<Project> {
    return (await this.projects.update(auth, projectId, input)).project;
  }
}
