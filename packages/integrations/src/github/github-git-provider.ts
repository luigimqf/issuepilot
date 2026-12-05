// GitProvider sobre a REST v3 do GitHub (e GraphQL para marcar PR pronto para revisão), com o token da
// instalação. https://docs.github.com/en/rest
import { IntegrationError } from "../errors.js";
import type {
  GitConnection,
  GitFile,
  GitProvider,
  GitProviderFactory,
  GitRepository,
  PullRequest,
  ReviewComment,
  ReviewStatus,
} from "../git/git-provider.js";
import { GITHUB_API_URL, type GithubApp } from "./github-app.js";

const PAGE_SIZE = 100;
const MAX_PAGES = 10;

interface RepoResponse {
  id?: number;
  full_name?: string;
  default_branch?: string;
  private?: boolean;
}

interface PullResponse {
  number?: number;
  html_url?: string;
  draft?: boolean;
  state?: string;
  merged_at?: string | null;
  node_id?: string;
  head?: { ref?: string };
  base?: { ref?: string };
}

function repoPath(repo: string): string {
  const [owner, name, ...rest] = repo.split("/");
  if (!owner || !name || rest.length > 0) {
    throw new IntegrationError("not_found", "Repositório deve ser dono/nome.");
  }
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

function toPullRequest(pr: PullResponse): PullRequest {
  if (typeof pr.number !== "number" || !pr.html_url || !pr.head?.ref || !pr.base?.ref) {
    throw new IntegrationError("invalid_response", "GitHub devolveu um PR incompleto.");
  }
  return {
    number: pr.number,
    url: pr.html_url,
    draft: pr.draft ?? false,
    state: pr.merged_at ? "merged" : pr.state === "closed" ? "closed" : "open",
    head: pr.head.ref,
    base: pr.base.ref,
  };
}

export class GithubGitProvider implements GitProvider {
  constructor(
    private readonly app: GithubApp,
    private readonly connection: GitConnection,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.app.installationToken(this.connection.installationId);
    return this.app.http.json<T>(path.startsWith("https://") ? path : `${GITHUB_API_URL}${path}`, {
      method,
      headers: {
        ...this.app.headers(token),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private async paginate<T, R = T[]>(
    path: string,
    pick: (page: R) => T[] = (p) => p as T[],
  ): Promise<T[]> {
    const items: T[] = [];
    const separator = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch =
        pick(await this.call<R>("GET", `${path}${separator}per_page=${PAGE_SIZE}&page=${page}`)) ??
        [];
      items.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }
    return items;
  }

  async listRepositories(): Promise<GitRepository[]> {
    const repos = await this.paginate<RepoResponse, { repositories?: RepoResponse[] }>(
      "/installation/repositories",
      (page) => page?.repositories ?? [],
    );
    return repos.flatMap((r) =>
      typeof r.id === "number" && r.full_name
        ? [
            {
              id: String(r.id),
              fullName: r.full_name,
              defaultBranch: r.default_branch ?? "main",
              private: r.private ?? true,
            },
          ]
        : [],
    );
  }

  async getFile(repo: string, path: string, ref: string): Promise<GitFile | null> {
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    let file: { type?: string; content?: string; encoding?: string; sha?: string; path?: string };
    try {
      file = await this.call(
        "GET",
        `${repoPath(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`,
      );
    } catch (error) {
      // 404 vale tanto para arquivo ausente quanto para repositório fora da instalação.
      if (error instanceof IntegrationError && error.code === "not_found") return null;
      throw error;
    }
    if (file?.type !== "file" || typeof file.content !== "string" || !file.sha) return null;
    const content =
      file.encoding === "base64"
        ? Buffer.from(file.content, "base64").toString("utf8")
        : file.content;
    return { path: file.path ?? path, ref, content, sha: file.sha };
  }

  async getBranchHead(repo: string, branch: string): Promise<string> {
    const ref = await this.call<{ object?: { sha?: string } }>(
      "GET",
      `${repoPath(repo)}/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`,
    );
    const sha = ref?.object?.sha;
    if (!sha) throw new IntegrationError("not_found", "Branch não encontrado.");
    return sha;
  }

  async createBranch(repo: string, input: { name: string; fromRef: string }): Promise<void> {
    const sha = /^[0-9a-f]{40}$/.test(input.fromRef)
      ? input.fromRef
      : await this.getBranchHead(repo, input.fromRef).catch((error: unknown) => {
          if (error instanceof IntegrationError && error.code === "not_found") {
            throw new IntegrationError("not_found", "Ref de origem não encontrado.");
          }
          throw error;
        });
    await this.call("POST", `${repoPath(repo)}/git/refs`, { ref: `refs/heads/${input.name}`, sha });
  }

  async openPullRequest(
    repo: string,
    input: { title: string; body: string; head: string; base: string; draft: boolean },
  ): Promise<PullRequest> {
    return toPullRequest(await this.call<PullResponse>("POST", `${repoPath(repo)}/pulls`, input));
  }

  async markReadyForReview(repo: string, number: number): Promise<void> {
    const pr = await this.call<PullResponse>("GET", `${repoPath(repo)}/pulls/${number}`);
    if (!pr?.node_id)
      throw new IntegrationError("invalid_response", "GitHub não devolveu o id do PR.");
    if (pr.draft === false) return;
    const result = await this.call<{ errors?: unknown[] }>("POST", `${GITHUB_API_URL}/graphql`, {
      query:
        "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
      variables: { id: pr.node_id },
    });
    // A GraphQL responde 200 mesmo com erro.
    if (result?.errors?.length) {
      throw new IntegrationError("invalid_response", "GitHub recusou marcar o PR como pronto.");
    }
  }

  async getReviewStatus(repo: string, number: number): Promise<ReviewStatus> {
    const reviews = await this.paginate<{ user?: { login?: string } | null; state?: string }>(
      `${repoPath(repo)}/pulls/${number}/reviews`,
    );
    // Em ordem cronológica: vale a última revisão decisiva de cada revisor; DISMISSED anula a anterior.
    const latest = new Map<string, "approved" | "changes_requested">();
    for (const review of reviews) {
      const login = review.user?.login;
      if (!login) continue;
      if (review.state === "APPROVED") latest.set(login, "approved");
      else if (review.state === "CHANGES_REQUESTED") latest.set(login, "changes_requested");
      else if (review.state === "DISMISSED") latest.delete(login);
    }
    const states = [...latest.values()];
    if (states.includes("changes_requested")) return "changes_requested";
    return states.includes("approved") ? "approved" : "pending";
  }

  async listReviewComments(repo: string, number: number): Promise<ReviewComment[]> {
    const comments = await this.paginate<{
      id?: number;
      user?: { login?: string } | null;
      body?: string;
      path?: string | null;
      line?: number | null;
      created_at?: string;
    }>(`${repoPath(repo)}/pulls/${number}/comments`);
    return comments.flatMap((c) =>
      typeof c.id === "number"
        ? [
            {
              id: String(c.id),
              author: c.user?.login ?? "",
              body: c.body ?? "",
              path: c.path ?? null,
              line: c.line ?? null,
              createdAt: new Date(c.created_at ?? 0),
            },
          ]
        : [],
    );
  }
}

export class GithubGitProviderFactory implements GitProviderFactory {
  constructor(private readonly app: GithubApp) {}

  create(connection: GitConnection): GitProvider {
    return new GithubGitProvider(this.app, connection);
  }
}
