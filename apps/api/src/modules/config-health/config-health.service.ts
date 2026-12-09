// Saúde da configuração (RF-012; spec 008): o único lugar que calcula as checagens, para o plugin
// (`/issue-pilot:doc`), o console (tela Início) e o bloqueio de `spec` e `dev` (422 CONFIG_INCOMPLETE).
import { Inject, Injectable } from "@nestjs/common";
import type { ConfigHealthQuery, HealthCheck, HealthReport } from "@issue-pilot/contracts";
import { projectsRepo, repositoriesRepo, type DbClient, type Tx } from "@issue-pilot/db";
import {
  can,
  evaluateConfigHealth,
  hasAccessToProject,
  hasBlockingPending,
  isBlockingPending,
} from "@issue-pilot/domain";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, DB_CLIENT } from "../../infra/tokens.js";
import { loadHealthSnapshot, type HealthScope } from "./snapshot.js";

@Injectable()
export class ConfigHealthService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** GET /config-health: relatório no escopo pedido, conforme a permissão de quem pede. */
  async report(auth: UserAuth, query: ConfigHealthQuery): Promise<HealthReport> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const scope = await this.scopeFor(tx, auth, query);
      const checks = await this.evaluate(tx, scope, query.pluginVersion);
      return { blocking: hasBlockingPending(checks), checks };
    });
  }

  /**
   * Itens bloqueantes pendentes do repositório (os mesmos de `GET /config-health?repositoryId=`). Não confere
   * permissão: quem chama já autorizou a ação (as rotas de tarefa das features 010, 011 e 013).
   */
  async blockingChecks(
    tenantId: string,
    repositoryId: string,
    options: { pluginVersion?: string } = {},
  ): Promise<HealthCheck[]> {
    return this.db.withTenant(tenantId, async (tx) => {
      const repository = await repositoriesRepo.findRepository(tx, repositoryId);
      if (!repository) throw ApiError.notFound();
      const scope = { projectId: repository.projectId, repositories: [repository] };
      return (await this.evaluate(tx, scope, options.pluginVersion)).filter(isBlockingPending);
    });
  }

  /** Recusa com 422 CONFIG_INCOMPLETE se o repositório tem pendência bloqueante (`spec` e `dev`). */
  async assertNoBlocking(
    tenantId: string,
    repositoryId: string,
    options: { pluginVersion?: string } = {},
  ): Promise<void> {
    const blocking = await this.blockingChecks(tenantId, repositoryId, options);
    if (blocking.length > 0) throw ApiError.configIncomplete(blocking);
  }

  private async evaluate(
    tx: Tx,
    scope: HealthScope,
    pluginVersion: string | undefined,
  ): Promise<HealthCheck[]> {
    const snapshot = await loadHealthSnapshot(tx, scope, {
      appUrl: this.config.appUrl,
      ...(pluginVersion
        ? { plugin: { version: pluginVersion, minVersion: this.config.pluginMinVersion } }
        : {}),
    });
    return evaluateConfigHealth(snapshot);
  }

  /**
   * Escopo e permissão (decisão P2 da spec). Com `repositoryId` (plugin): `config_health.read` ou
   * `pipeline.execute` no projeto do repositório. Nas outras formas (console): `config_health.read`, no
   * projeto pedido ou, sem projeto, em qualquer escopo. Projeto ou repositório que a pessoa não enxerga → 404.
   */
  private async scopeFor(tx: Tx, auth: UserAuth, query: ConfigHealthQuery): Promise<HealthScope> {
    const { permissions } = auth;
    if (query.repositoryId) {
      const repository = await repositoriesRepo.findRepository(tx, query.repositoryId);
      if (!repository || !hasAccessToProject(permissions, repository.projectId)) {
        throw ApiError.notFound();
      }
      const allowed =
        can(permissions, "config_health.read", repository.projectId) ||
        can(permissions, "pipeline.execute", repository.projectId);
      if (!allowed) throw ApiError.forbidden();
      return { projectId: repository.projectId, repositories: [repository] };
    }
    if (query.projectId) {
      const project = await projectsRepo.findProject(tx, query.projectId);
      if (!project || !hasAccessToProject(permissions, project.id)) throw ApiError.notFound();
      if (!can(permissions, "config_health.read", project.id)) throw ApiError.forbidden();
      return { projectId: project.id, repositories: project.repositories };
    }
    if (!permissions.some((p) => p.permission === "config_health.read")) throw ApiError.forbidden();
    return { projectId: null, repositories: [] };
  }
}
