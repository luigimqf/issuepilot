// Repositório Git (GitHub no MVP). Uma instância vale para uma instalação do app; o adapter obtém o token de
// instalação sozinho (em memória, nunca gravado). Repositórios são identificados por `dono/nome`.

export interface GitConnection {
  installationId: string;
}

export interface GitRepository {
  id: string;
  /** `dono/nome`. */
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export interface GitFile {
  path: string;
  ref: string;
  content: string;
  sha: string;
}

export interface PullRequest {
  /** Id do PR no fornecedor (no GitHub, o `node_id`). */
  id: string;
  number: number;
  url: string;
  draft: boolean;
  state: "open" | "closed" | "merged";
  head: string;
  base: string;
}

export type ReviewStatus = "pending" | "approved" | "changes_requested";

export interface ReviewComment {
  id: string;
  author: string;
  body: string;
  path: string | null;
  line: number | null;
  createdAt: Date;
}

/** Revisão de um PR com os comentários dela: só o texto e a referência (`arquivo:linha`), nunca o diff. */
export interface PullRequestReview {
  id: string;
  state: "approved" | "changes_requested" | "commented" | "dismissed";
  /** Login do revisor. */
  author: string;
  body: string;
  url: string;
  submittedAt: Date | null;
  comments: ReviewComment[];
}

export interface GitProvider {
  /** Repositórios que a instalação alcança. */
  listRepositories(): Promise<GitRepository[]>;
  /** Conteúdo de um arquivo; `null` se não existe nesse ref. */
  getFile(repo: string, path: string, ref: string): Promise<GitFile | null>;
  /** Sha do commit atual de um branch; branch ausente → `not_found`. */
  getBranchHead(repo: string, branch: string): Promise<string>;
  createBranch(repo: string, input: { name: string; fromRef: string }): Promise<void>;
  openPullRequest(
    repo: string,
    input: { title: string; body: string; head: string; base: string; draft: boolean },
  ): Promise<PullRequest>;
  /** PR aberto cuja branch de origem é `head`; `null` se não há. */
  findOpenPullRequest(repo: string, head: string): Promise<PullRequest | null>;
  getPullRequest(repo: string, number: number): Promise<PullRequest>;
  updatePullRequest(
    repo: string,
    number: number,
    input: { title: string; body: string },
  ): Promise<void>;
  markReadyForReview(repo: string, number: number): Promise<void>;
  /** Volta o PR a rascunho; PR que já é rascunho fica como está. */
  convertToDraft(repo: string, number: number): Promise<void>;
  /** Uma revisão do PR com os comentários feitos nela; inexistente → `not_found`. */
  getReview(repo: string, number: number, reviewId: string): Promise<PullRequestReview>;
  /** Situação das revisões: a última de cada revisor decide (alguma pedindo mudança vence). */
  getReviewStatus(repo: string, number: number): Promise<ReviewStatus>;
  listReviewComments(repo: string, number: number): Promise<ReviewComment[]>;
}

export interface GitProviderFactory {
  create(connection: GitConnection): GitProvider;
}
