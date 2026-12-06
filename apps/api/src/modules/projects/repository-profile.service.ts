// Perfil técnico do repositório (RF-007, feature 004, adendo de 2026-12-06). Um projeto pode ter repositórios
// com stacks diferentes: o repositório com perfil próprio usa a sua stack e os seus comandos no lugar dos do
// projeto, por inteiro (sem herança campo a campo). As convenções ficam só no perfil do projeto.
import { Inject, Injectable } from "@nestjs/common";
import type { RepositoryProfile, RepositoryProfileInput } from "@issue-pilot/contracts";
import {
  appendEvent,
  projectProfilesRepo,
  repositoriesRepo,
  repositoryProfilesRepo,
  type DbClient,
  type RepositoryRow,
  type Tx,
} from "@issue-pilot/db";
import {
  can,
  EMPTY_REPOSITORY_PROFILE,
  hasAccessToProject,
  repositoryProfileChanges,
  resolveRepositoryProfile,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";

@Injectable()
export class RepositoryProfileService {
  constructor(@Inject(DB_CLIENT) private readonly db: DbClient) {}

  /** Perfil efetivo: o próprio ou, sem ele, a parte técnica do perfil do projeto. */
  async get(auth: UserAuth, repositoryId: string): Promise<RepositoryProfile> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const repo = await this.findAccessible(tx, auth, repositoryId);
      return resolveRepositoryProfile(
        await projectProfilesRepo.findProjectProfile(tx, repo.projectId),
        await repositoryProfilesRepo.findRepositoryProfile(tx, repositoryId),
      );
    });
  }

  async replace(
    auth: UserAuth,
    repositoryId: string,
    input: RepositoryProfileInput,
  ): Promise<RepositoryProfile> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const repo = await this.findManageable(tx, auth, repositoryId);
      const before =
        (await repositoryProfilesRepo.findRepositoryProfile(tx, repositoryId)) ??
        EMPTY_REPOSITORY_PROFILE;
      const after = await repositoryProfilesRepo.upsertRepositoryProfile(tx, {
        id: uuidv7(),
        tenantId: auth.tenantId,
        repositoryId,
        ...input,
      });
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "repository_profile.updated",
        actorType: "user",
        actorId: auth.userId,
        projectId: repo.projectId,
        payload: { repositoryId, changed: repositoryProfileChanges(before, after) },
      });
      return resolveRepositoryProfile(null, after);
    });
  }

  /** Volta ao perfil do projeto. Sem perfil próprio, não faz nada (e não grava evento). */
  async remove(auth: UserAuth, repositoryId: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const repo = await this.findManageable(tx, auth, repositoryId);
      if (!(await repositoryProfilesRepo.deleteRepositoryProfile(tx, repositoryId))) return;
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "repository_profile.removed",
        actorType: "user",
        actorId: auth.userId,
        projectId: repo.projectId,
        payload: { repositoryId },
      });
    });
  }

  /** Repositório de um projeto que o usuário enxerga; senão 404. */
  private async findAccessible(tx: Tx, auth: UserAuth, repositoryId: string) {
    const repo = await repositoriesRepo.findRepository(tx, repositoryId);
    if (!repo || !hasAccessToProject(auth.permissions, repo.projectId)) throw ApiError.notFound();
    return repo;
  }

  /** `projects.manage` no tenant inteiro ou no projeto do repositório: sem acesso → 404; sem permissão → 403. */
  private async findManageable(
    tx: Tx,
    auth: UserAuth,
    repositoryId: string,
  ): Promise<RepositoryRow> {
    const repo = await this.findAccessible(tx, auth, repositoryId);
    if (!can(auth.permissions, "projects.manage", repo.projectId)) throw ApiError.forbidden();
    return repo;
  }
}
