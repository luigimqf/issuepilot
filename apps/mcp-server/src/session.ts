// Verificação comum a toda ferramenta (spec 007): autenticado, tenant ativo e, nas ferramentas de pipeline,
// `pipeline.execute` no projeto do repositório local. A API confere de novo em cada rota; aqui o dev recebe
// o texto certo antes de qualquer trabalho.
import type { Me, Project, Repository } from "@issue-pilot/contracts";
import { ApiRequestError, type ApiClient } from "./api-client.js";
import { withoutCredentials } from "./git.js";
import { MESSAGES, ToolError, type ToolKind } from "./messages.js";
import type { TokenStore } from "./token-store/index.js";

/** Repositório local resolvido para o repositório e o projeto vinculados no console. */
export interface RepositoryLink {
  repositoryId: string;
  /** `dono/repo`, como está vinculado no console. */
  fullName: string;
  projectId: string;
  projectName: string;
  /** Branch padrão, como o servidor a conhece (base da branch da tarefa e da comparação dos gates). */
  defaultBranch: string;
  /** Situação do `CLAUDE.md` no branch padrão, como o servidor a conhece (`missing`, `unknown`…). */
  claudeMdStatus: Repository["claudeMd"]["status"];
  /** Commit do `CLAUDE.md` validado no branch padrão; nulo enquanto não há arquivo validado. */
  claudeMdCommitSha: string | null;
}

export interface SessionContext {
  token: string;
  me: Me;
  /** Nulo: a pasta não é um repositório, não tem `origin` ou o repositório não está vinculado. */
  repository: RepositoryLink | null;
}

/** Códigos em que o token guardado não serve mais: ele sai do cofre. */
const TOKEN_GONE = new Set(["UNAUTHORIZED", "TOKEN_REVOKED", "TOKEN_EXPIRED"]);

/**
 * Validade do que fica em memória (`/me` e o vínculo do repositório): papel trocado ou repositório vinculado
 * no console aparece em até 1 minuto, sem reiniciar o Claude Code. A API confere as permissões em toda rota.
 */
export const SESSION_CACHE_MS = 60_000;

export class Session {
  private token: string | null | undefined;
  private me: Me | undefined;
  private link: RepositoryLink | null | undefined;
  /** Quando `me` e `link` foram lidos da API. */
  private loadedAt = 0;

  constructor(
    private readonly api: ApiClient,
    private readonly store: TokenStore,
    private readonly origin: () => Promise<string | null>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Login concluído: guarda o token novo e esquece o que estava em memória. */
  async signIn(token: string): Promise<void> {
    await this.store.set(token);
    this.reset();
    this.token = token;
  }

  /** Passa pela verificação comum ou lança `ToolError` com o texto da spec. */
  async require(kind: ToolKind): Promise<SessionContext> {
    this.token ??= await this.store.get();
    const token = this.token;
    if (!token) throw new ToolError(MESSAGES.notLoggedIn);

    const fresh = this.now() - this.loadedAt < SESSION_CACHE_MS;
    let me = fresh ? this.me : undefined;
    let repository = fresh ? this.link : undefined;
    if (me === undefined || repository === undefined) {
      try {
        me = await this.api.request<Me>("GET", "/me", { token });
        repository = await this.resolveRepository(token);
      } catch (error) {
        this.me = undefined;
        this.link = undefined;
        await this.invalidate(error);
        throw error;
      }
      this.me = me;
      this.link = repository;
      this.loadedAt = this.now();
    }

    if (kind === "pipeline") {
      const grants = me.permissions.filter((p) => p.permission === "pipeline.execute");
      if (grants.length === 0) throw new ToolError(MESSAGES.noPipelinePermission);
      if (!repository) throw new ToolError(MESSAGES.notLinked);
      const allowed = grants.some(
        (p) => p.projectId === null || p.projectId === repository.projectId,
      );
      if (!allowed) throw new ToolError(MESSAGES.noPipelinePermission);
    }
    return { token, me, repository };
  }

  /** Erro de uma chamada à API feita com a sessão: se o token deixou de valer, esquece-o. */
  async invalidate(error: unknown): Promise<void> {
    if (!(error instanceof ApiRequestError)) return;
    if (TOKEN_GONE.has(error.code)) {
      await this.store.clear().catch(() => undefined);
      this.reset();
    } else if (error.status === 401 || error.status === 403) {
      // Tenant suspenso ou permissão mudou: confere de novo na próxima chamada, sem apagar o token.
      this.me = undefined;
      this.link = undefined;
    }
  }

  private reset(): void {
    this.token = undefined;
    this.me = undefined;
    this.link = undefined;
  }

  /** Remote `origin` → repositório vinculado e nome do projeto. Não vinculado (404) ou remote inválido (400): nulo. */
  private async resolveRepository(token: string): Promise<RepositoryLink | null> {
    const remote = await this.origin();
    if (!remote) return null;
    let repository: Repository;
    try {
      repository = await this.api.request<Repository>("GET", "/repositories/resolve", {
        token,
        query: { remoteUrl: withoutCredentials(remote) },
      });
    } catch (error) {
      if (error instanceof ApiRequestError && (error.status === 404 || error.status === 400)) {
        return null;
      }
      throw error;
    }
    const project = await this.api.request<Project>("GET", `/projects/${repository.projectId}`, {
      token,
    });
    return {
      repositoryId: repository.id,
      fullName: repository.fullName,
      projectId: repository.projectId,
      projectName: project.name,
      defaultBranch: repository.defaultBranch,
      claudeMdStatus: repository.claudeMd.status,
      claudeMdCommitSha: repository.claudeMd.commitSha ?? null,
    };
  }
}
