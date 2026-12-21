// Repositórios vinculados a projetos (RF-004, feature 003): listar os do GitHub conectado, vincular (com a
// checagem do CLAUDE.md no commit atual do branch padrão), desvincular e revalidar sob demanda.
import { Inject, Injectable } from "@nestjs/common";
import {
  CLI_MESSAGES,
  PROJECT_MESSAGES,
  type AvailableGitRepository,
  type ClaudeMdCheck,
  type Repository,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  consistencyFindingsRepo,
  isUniqueViolation,
  projectsRepo,
  repositoriesRepo,
  knowledgeRepo,
  rulesRepo,
  type DbClient,
  type RepositoryRow,
  type Tx,
} from "@issue-pilot/db";
import {
  can,
  hasAccessToProject,
  knowledgeEventPayload,
  parseRemoteUrl,
  ruleEventPayload,
  type Permission,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { ClaudeMdConsistencyQueue } from "../../infra/queues.js";
import { CLAUDE_MD_CONSISTENCY_QUEUE, DB_CLIENT } from "../../infra/tokens.js";
import { ClaudeMdCheckService, toClaudeMdCheck } from "./claude-md-check.service.js";
import { GithubAccessService } from "./github-access.service.js";
import { toRepository } from "./mappers.js";

@Injectable()
export class RepositoriesService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(CLAUDE_MD_CONSISTENCY_QUEUE) private readonly claudeMdQueue: ClaudeMdConsistencyQueue,
    private readonly github: GithubAccessService,
    private readonly claudeMd: ClaudeMdCheckService,
  ) {}

  /** `projects.manage` em qualquer escopo (o guard só sabe exigir no tenant inteiro ou num projeto da rota). */
  async listAvailable(auth: UserAuth, q?: string): Promise<{ data: AvailableGitRepository[] }> {
    if (!auth.permissions.some((p) => p.permission === "projects.manage")) {
      throw ApiError.forbidden();
    }
    const git = await this.github.git(auth.tenantId);
    const repos = await this.github.call(() => git.listRepositories());
    const linked = await this.db.withTenant(auth.tenantId, (tx) =>
      repositoriesRepo.listLinkedProjects(tx, "github"),
    );
    const needle = q?.toLowerCase();
    return {
      data: repos
        .filter((r) => !needle || r.fullName.toLowerCase().includes(needle))
        .map((r) => ({
          externalId: r.id,
          fullName: r.fullName,
          defaultBranch: r.defaultBranch,
          linkedProjectId: linked.get(r.id) ?? null,
        })),
    };
  }

  async listForProject(auth: UserAuth, projectId: string): Promise<{ data: Repository[] }> {
    if (!hasAccessToProject(auth.permissions, projectId)) throw ApiError.notFound();
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const project = await projectsRepo.findProject(tx, projectId);
      if (!project) throw ApiError.notFound();
      return { data: project.repositories.map(toRepository) };
    });
  }

  /** O guard já conferiu `projects.manage` no tenant ou no projeto (404 sem acesso). */
  async link(auth: UserAuth, projectId: string, externalId: string): Promise<Repository> {
    const project = await this.db.withTenant(auth.tenantId, (tx) =>
      projectsRepo.findProject(tx, projectId),
    );
    if (!project) throw ApiError.notFound();
    const git = await this.github.git(auth.tenantId);
    const repos = await this.github.call(() => git.listRepositories());
    const found = repos.find((r) => r.id === externalId);
    if (!found) throw ApiError.notFound(PROJECT_MESSAGES.repositoryNotFound);
    await this.assertNotLinked(auth.tenantId, externalId, found.fullName);

    // Chamadas ao GitHub fora da transação.
    const reading = await this.github.call(() => this.claudeMd.read(git, found));
    try {
      const row = await this.db.withTenant(auth.tenantId, async (tx) => {
        const inserted = await repositoriesRepo.insertRepository(tx, {
          id: uuidv7(),
          tenantId: auth.tenantId,
          projectId,
          provider: "github",
          externalId,
          fullName: found.fullName,
          defaultBranch: found.defaultBranch,
          claudeMdStatus: reading.status,
          claudeMdMissingSections: reading.missingSections,
          claudeMdCommitSha: reading.commitSha,
          claudeMdCheckedAt: this.claudeMd.now(),
          claudeMdContentSha256: reading.contentSha256,
        });
        await appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: "repository.linked",
          actorType: "user",
          actorId: auth.userId,
          projectId,
          payload: {
            repositoryId: inserted.id,
            projectId,
            fullName: inserted.fullName,
            claudeMdStatus: reading.status,
          },
        });
        return inserted;
      });
      // Depois do commit: compara o CLAUDE.md com as regras do tenant no worker (feature 008).
      await this.enqueueConsistency(row);
      return toRepository(row);
    } catch (error) {
      // Corrida entre a pré-checagem e o INSERT: o único do banco vira o mesmo 409.
      if (isUniqueViolation(error))
        await this.assertNotLinked(auth.tenantId, externalId, found.fullName);
      throw error;
    }
  }

  async unlink(auth: UserAuth, repositoryId: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      // Trava a linha: criar ou aprovar regra deste repositório (que trava em `share`) espera o desvínculo, e
      // o desvínculo espera quem já está gravando uma regra dele.
      const repo = await repositoriesRepo.findRepository(tx, repositoryId, { lock: "update" });
      if (!repo) throw ApiError.notFound();
      assertProjectPermission(auth, repo.projectId, "projects.manage");
      // O repositório é apagado e as regras dele ficam (versões são citadas por spec e auditoria): as ativas de
      // escopo `repository` são arquivadas e as sugeridas, recusadas, antes da exclusão (feature 005).
      const retired = await rulesRepo.retireRepositoryRules(tx, repositoryId);
      const unlinkedPayload = {
        reason: "repository_unlinked",
        repositoryId,
        repositoryFullName: repo.fullName,
      };
      for (const [eventType, list] of [
        ["rule.archived", retired.archived],
        ["rule.rejected", retired.rejected],
      ] as const) {
        for (const rule of list) {
          if (eventType === "rule.archived") {
            await consistencyFindingsRepo.resolveFindingsForRule(tx, rule.id);
          }
          await appendEvent(tx, {
            tenantId: auth.tenantId,
            eventType,
            actorType: "user",
            actorId: auth.userId,
            projectId: repo.projectId,
            ruleVersionIds: [rule.currentVersionId],
            payload: ruleEventPayload(rule, unlinkedPayload),
          });
        }
      }
      // Os documentos da base de conhecimento de escopo `repository` também ficam, arquivados (feature 006):
      // saem da lista e da busca. As sugeridas que vieram deles já foram recusadas acima, pelo escopo.
      for (const document of await knowledgeRepo.archiveRepositoryDocuments(tx, repositoryId)) {
        await appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: "knowledge.document_archived",
          actorType: "user",
          actorId: auth.userId,
          projectId: repo.projectId,
          payload: knowledgeEventPayload(document, null, unlinkedPayload),
        });
      }
      // Os achados de `CLAUDE.md` × regra do repositório deixam de valer (feature 008).
      await consistencyFindingsRepo.resolveClaudeMdFindings(tx, repositoryId);
      await repositoriesRepo.deleteRepository(tx, repositoryId);
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "repository.unlinked",
        actorType: "user",
        actorId: auth.userId,
        projectId: repo.projectId,
        payload: { repositoryId, projectId: repo.projectId, fullName: repo.fullName },
      });
    });
  }

  /** Revalidação sob demanda (modo servidor): lê o CLAUDE.md no commit atual do branch padrão. */
  async check(auth: UserAuth, repositoryId: string): Promise<ClaudeMdCheck> {
    const repo = await this.findAccessible(auth, repositoryId);
    const git = await this.github.git(auth.tenantId);
    const reading = await this.github.call(() => this.claudeMd.read(git, repo));
    const result = await this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await repositoriesRepo.findRepository(tx, repositoryId);
      if (!current) throw ApiError.notFound();
      const saved = await this.claudeMd.save(tx, current, reading, {
        type: "user",
        id: auth.userId,
      });
      return { saved, conflicting: await this.conflictingRuleVersionIds(tx, repositoryId) };
    });
    // Depois do commit: conteúdo ainda não comparado com as regras vai para o worker (feature 008).
    await this.enqueueConsistency(result.saved);
    return toClaudeMdCheck(result.saved, result.conflicting);
  }

  /**
   * Modo `content` (feature 008; ADR-0011): o plugin envia o `CLAUDE.md` local. O servidor confere as seções e
   * diz se o conteúdo é o validado no branch padrão. Não lê o GitHub, não grava, não gera evento e não dispara IA.
   */
  async checkContent(
    auth: UserAuth,
    repositoryId: string,
    content: string,
    commitSha: string | undefined,
  ): Promise<ClaudeMdCheck> {
    const repo = await this.findAccessible(auth, repositoryId);
    const conflicting = await this.db.withTenant(auth.tenantId, (tx) =>
      this.conflictingRuleVersionIds(tx, repositoryId),
    );
    const result = this.claudeMd.checkContent(repo, content);
    return {
      status: result.status,
      commitSha: commitSha ?? null,
      missingSections: result.missingSections,
      conflictingRuleVersionIds: conflicting,
      checkedAt: null,
      matchesValidated: result.matchesValidated,
    };
  }

  private async conflictingRuleVersionIds(tx: Tx, repositoryId: string): Promise<string[]> {
    const findings = await consistencyFindingsRepo.listOpenClaudeMdFindings(tx, [repositoryId]);
    return findings.map((finding) => finding.ruleVersionId);
  }

  private async enqueueConsistency(saved: RepositoryRow): Promise<void> {
    if (!this.claudeMd.needsConsistencyCheck(saved)) return;
    await this.claudeMdQueue.enqueue({ tenantId: saved.tenantId, repositoryId: saved.id });
  }

  /**
   * GET /repositories/resolve: repositório vinculado ao remote do Git do dev. Não vinculado, de outro host ou
   * de projeto que o usuário não enxerga → 404 (a mesma resposta: não revela o que existe no tenant).
   */
  async resolve(auth: UserAuth, remoteUrl: string): Promise<Repository> {
    const remote = parseRemoteUrl(remoteUrl);
    if (!remote) throw ApiError.validation(CLI_MESSAGES.invalidRemoteUrl);
    const provider = PROVIDER_BY_HOST.get(remote.host);
    const repo = provider
      ? await this.db.withTenant(auth.tenantId, (tx) =>
          repositoriesRepo.findLinkedByFullName(tx, provider, remote.fullName),
        )
      : null;
    if (!repo || !hasAccessToProject(auth.permissions, repo.projectId)) {
      throw ApiError.notFound(CLI_MESSAGES.repositoryNotLinked);
    }
    return toRepository(repo);
  }

  /** Repositório de um projeto que o usuário enxerga; senão 404. */
  private async findAccessible(auth: UserAuth, repositoryId: string): Promise<RepositoryRow> {
    const repo = await this.db.withTenant(auth.tenantId, (tx) =>
      repositoriesRepo.findRepository(tx, repositoryId),
    );
    if (!repo || !hasAccessToProject(auth.permissions, repo.projectId)) throw ApiError.notFound();
    return repo;
  }

  private async assertNotLinked(tenantId: string, externalId: string, fullName: string) {
    const existing = await this.db.withTenant(tenantId, async (tx) => {
      return (
        (await repositoriesRepo.findByExternalId(tx, "github", externalId)) ??
        (await repositoriesRepo.findByFullName(tx, fullName))
      );
    });
    if (existing) throw ApiError.conflict(PROJECT_MESSAGES.alreadyLinked(existing.projectName));
  }
}

/** Host do remote do Git → provedor dos repositórios vinculados (só GitHub no MVP). */
const PROVIDER_BY_HOST = new Map<string, RepositoryRow["provider"]>([["github.com", "github"]]);

/** Mesma regra do PermissionGuard, para rotas cujo projeto vem do recurso: sem acesso → 404; sem permissão → 403. */
function assertProjectPermission(auth: UserAuth, projectId: string, permission: Permission) {
  if (can(auth.permissions, permission, projectId)) return;
  if (!hasAccessToProject(auth.permissions, projectId)) throw ApiError.notFound();
  throw ApiError.forbidden();
}
