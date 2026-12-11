// Perfil do projeto (RF-007, feature 004): stack, comandos e convenções; um documento por projeto, substituído
// por inteiro a cada PUT. A linha nasce no primeiro salvamento; antes disso o GET devolve tudo nulo.
// Projeto arquivado é aceito (a tela esconde a ação).
import { Inject, Injectable } from "@nestjs/common";
import type { ProjectProfile, ProjectProfileInput } from "@issue-pilot/contracts";
import {
  appendEvent,
  projectProfilesRepo,
  projectsRepo,
  type DbClient,
  type ProjectProfileRow,
} from "@issue-pilot/db";
import {
  EMPTY_PROJECT_PROFILE,
  hasAccessToProject,
  projectProfileChanges,
  type ProjectProfileState,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";

const toState = (row: ProjectProfileRow | null): ProjectProfileState =>
  row
    ? {
        stack: row.stack,
        testCommand: row.testCommand,
        lintCommand: row.lintCommand,
        typecheckCommand: row.typecheckCommand,
        buildCommand: row.buildCommand,
        branchConvention: row.branchConvention,
        commitConvention: row.commitConvention,
        prConvention: row.prConvention,
      }
    : EMPTY_PROJECT_PROFILE;

/** Linha do banco (ou nada) → `ProjectProfile` do contrato; usado também pelo contexto da spec (feature 011). */
export const projectProfileOf = (row: ProjectProfileRow | null): ProjectProfile => ({
  ...toState(row),
});

@Injectable()
export class ProjectProfileService {
  constructor(@Inject(DB_CLIENT) private readonly db: DbClient) {}

  /** Sem acesso ao projeto → 404, como projeto de outro tenant. */
  async get(auth: UserAuth, projectId: string): Promise<ProjectProfile> {
    if (!hasAccessToProject(auth.permissions, projectId)) throw ApiError.notFound();
    return this.db.withTenant(auth.tenantId, async (tx) => {
      if (!(await projectsRepo.findProject(tx, projectId))) throw ApiError.notFound();
      return { ...toState(await projectProfilesRepo.findProjectProfile(tx, projectId)) };
    });
  }

  /** O guard já conferiu `projects.manage` no tenant ou no projeto (404 sem acesso). */
  async replace(
    auth: UserAuth,
    projectId: string,
    input: ProjectProfileInput,
  ): Promise<ProjectProfile> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      if (!(await projectsRepo.findProject(tx, projectId))) throw ApiError.notFound();
      const before = toState(await projectProfilesRepo.findProjectProfile(tx, projectId));
      const after = toState(
        await projectProfilesRepo.upsertProjectProfile(tx, {
          id: uuidv7(),
          tenantId: auth.tenantId,
          projectId,
          ...input,
        }),
      );
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "project_profile.updated",
        actorType: "user",
        actorId: auth.userId,
        projectId,
        payload: { changed: projectProfileChanges(before, after) },
      });
      return { ...after };
    });
  }
}
