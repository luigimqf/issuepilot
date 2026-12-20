// Adapters fake de integração: só para testes (NODE_ENV=test; a fábrica recusa em outro ambiente).
// Tudo fica em memória num `FakeIntegrationsState` compartilhado pelos fakes, para o teste conferir o que
// aconteceu (webhooks registrados, apps desinstalados, comentários, transições).
//
// Cenários vêm do `code` que volta ao callback (a URL de autorização do fake aponta direto para o callback
// com `code=fake-ok`; o teste troca o código para outro cenário):
// - Jira: `fake-ok`, `fake-missing-scopes` (sem `manage:jira-webhook`), `fake-revoked` (conecta, mas o
//   token já nasce revogado), `fake-unavailable` (conecta, mas as chamadas seguintes encontram o Jira fora
//   do ar), `fake-multiple-sites` (a conta autorizou dois sites: acme e beta), `fake-other-site` (a conta
//   autorizou só o site beta, sem acesso ao acme), `fake-error` (fornecedor fora do ar já na troca do code).
//   "Cancelado" é `error=access_denied` no callback e não chega ao adapter.
// - GitHub: `fake-ok`, `fake-not-owner` (instalação não é do usuário), `fake-error`. "Pedido enviado" é
//   `setup_action=request` e "instalação em uso" é decidido pela API com o banco. Com `fake-ok`, a instalação
//   ganha os repositórios de `FAKE_GITHUB_REPOSITORIES` (CLAUDE.md válido, ausente e incompleto); um push
//   simulado usa os commits de `FAKE_GITHUB_COMMITS` no `after`.
import { randomInt, randomUUID } from "node:crypto";
import type {
  GitAuthProvider,
  GitInstallation,
  IssueTrackerAuthProvider,
  IssueTrackerSite,
  OAuthTokens,
} from "../auth/integration-auth-provider.js";
import { IntegrationError } from "../errors.js";
import type {
  GitConnection,
  GitFile,
  GitProvider,
  GitProviderFactory,
  GitRepository,
  PullRequest,
  PullRequestReview,
  ReviewComment,
  ReviewStatus,
} from "../git/git-provider.js";
import {
  TRACKER_COMMENTS_DEFAULT_LIMIT,
  type IssueFilters,
  type IssueTrackerConnection,
  type IssueTrackerProvider,
  type IssueTrackerProviderFactory,
  type RegisteredWebhooks,
  type TemplateValidation,
  type TrackerComment,
  type TrackerIssue,
  type TrackerStatus,
  type TrackerUser,
} from "../issue-tracker/issue-tracker-provider.js";
import type { ExternalAccount, UserAccountLinker } from "../auth/user-account-linker.js";
import { missingMarkdownSections } from "../issue-tracker/template-sections.js";
import {
  FakeGithubSharedStore,
  type FakeGithubFailure,
  type FakeReview,
} from "./fake-github-shared-store.js";
import { FAKE_JIRA_DEFAULT_SPACE, FakeJiraSharedStore } from "./fake-jira-shared-store.js";
import { GITHUB_REQUIRED_PERMISSIONS, JIRA_REQUIRED_SCOPES } from "../required-access.js";

const WEBHOOK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOKEN_TTL_MS = 60 * 60 * 1000;

export const FAKE_JIRA_SITE: IssueTrackerSite = {
  id: "fake-cloud-acme",
  url: "https://acme.atlassian.net",
  name: "acme",
};
/** Segundo site: nos cenários `fake-multiple-sites` (com o acme) e `fake-other-site` (sozinho). */
export const FAKE_JIRA_SECOND_SITE: IssueTrackerSite = {
  id: "fake-cloud-beta",
  url: "https://beta.atlassian.net",
  name: "beta",
};
export const FAKE_GITHUB_ACCOUNT = "acme";

/**
 * Commits conhecidos do fake de GitHub, para os testes mandarem no `after` de um push sem mexer no estado
 * do fake (que vive no processo da API). `legacyValidClaudeMd`: `acme/legacy` com um CLAUDE.md válido.
 */
export const FAKE_GITHUB_COMMITS = {
  legacyValidClaudeMd: "4c1a6d0e2b7f9a3c5e8d1b0f6a2c4e7d9b3f5a10",
} as const;

const CLAUDE_MD_SECTIONS = [
  "Arquitetura e pastas",
  "Padrões de código e nomenclatura",
  "Bibliotecas aprovadas e proibidas",
  "Como rodar testes, lint e build",
  "Convenções de branch, commit e PR",
  "Exemplos de referência",
];
const claudeMd = (sections: string[]) =>
  ["# CLAUDE.md", "", ...sections.flatMap((s) => [`## ${s}`, "Conteúdo de exemplo.", ""])].join(
    "\n",
  );

/**
 * Frase do `CLAUDE.md` de `acme/public-api` (feature 008): contradiz a regra "Toda rota pública exige
 * autenticação" no cenário de conflito `CLAUDE.md` × regra. O fake de IA reconhece o par
 * (`FAKE_AI_CLAUDE_MD_CONFLICTS`, em `packages/ai`).
 */
export const FAKE_CLAUDE_MD_PUBLIC_ROUTES = "rotas de /public não exigem autenticação";

/**
 * Repositórios que o fake semeia em toda instalação conectada com `fake-ok` (ids fixos; o branch padrão é
 * `main`, com o commit `head`). `claudeMd` nulo = sem CLAUDE.md na raiz.
 */
export const FAKE_GITHUB_REPOSITORIES: ReadonlyArray<{
  id: string;
  fullName: string;
  head: string;
  claudeMd: string | null;
}> = [
  {
    id: "1001",
    fullName: "acme/payments",
    head: "a001000000000000000000000000000000000001",
    claudeMd: claudeMd(CLAUDE_MD_SECTIONS),
  },
  {
    id: "1002",
    fullName: "acme/legacy",
    head: "a002000000000000000000000000000000000002",
    claudeMd: null,
  },
  {
    id: "1003",
    fullName: "acme/web",
    head: "a003000000000000000000000000000000000003",
    claudeMd: claudeMd(CLAUDE_MD_SECTIONS.slice(0, -1)),
  },
  {
    id: "1004",
    fullName: "acme/checkout",
    head: "a004000000000000000000000000000000000004",
    claudeMd: claudeMd(CLAUDE_MD_SECTIONS),
  },
  {
    // Válido, mas em conflito com uma regra (feature 008). Fica por último: os testes das features
    // anteriores usam os quatro primeiros.
    id: "1005",
    fullName: "acme/public-api",
    head: "a005000000000000000000000000000000000005",
    claudeMd: `${claudeMd(CLAUDE_MD_SECTIONS)}\nAs ${FAKE_CLAUDE_MD_PUBLIC_ROUTES}.\n`,
  },
];

/** Arquivos do fake: `<dono/nome>@<ref>:<caminho>` (o ref pode ser o nome do branch ou o sha do commit). */
const fileKey = (repo: string, ref: string, path: string) => `${repo}@${ref}:${path}`;

export const FAKE_JIRA_STATUSES: TrackerStatus[] = [
  { id: "10000", name: "A fazer", category: "todo" },
  { id: "10001", name: "Em análise", category: "in_progress" },
  { id: "10002", name: "Revisão técnica", category: "in_progress" },
  { id: "3", name: "Em andamento", category: "in_progress" },
  { id: "10003", name: "Concluído", category: "done" },
  { id: "10004", name: "Aprovado", category: "in_progress" },
];

export interface FakeWebhook {
  id: string;
  siteId: string;
  url: string;
  filter: string;
  expiresAt: Date;
}

export interface FakeIntegrationsOptions {
  /** Callback do Jira (`JIRA_OAUTH_REDIRECT_URI`). */
  jiraRedirectUri: string;
  /** Callback do GitHub (`<API_URL>/integrations/github/oauth/callback`). */
  githubRedirectUri: string;
  now?: () => Date;
  /**
   * Instalação do GitHub que este processo não conectou conta como instalada por outro processo, com os
   * repositórios fixos (`INTEGRATIONS_FAKE_REMOTE_INSTALLATIONS=on`). É o caso do worker do e2e: a conexão é
   * feita na API, e o estado do fake não é compartilhado entre os processos. Vale também para as tarefas do
   * Jira (feature 009): a tarefa que este processo não conhece nasce sob demanda, no primeiro status do site e
   * sem labels, e guarda o que a sincronização aplicar.
   */
  remoteInstallations?: boolean;
  /**
   * Pasta onde as tarefas e os comentários do fake do Jira ficam gravados (`INTEGRATIONS_FAKE_DIR`, feature
   * 010), para a API, o worker e o teste do e2e verem o mesmo Jira. Sem ela, o estado fica na memória.
   */
  sharedDir?: string;
}

/** Estado compartilhado pelos fakes; os testes leem e preparam por aqui. */
export class FakeIntegrationsState {
  /** Relógio do fake (os testes podem adiantar junto com o do serviço). */
  now: () => Date;
  readonly webhooks: FakeWebhook[] = [];
  readonly issues = new Map<string, TrackerIssue>();
  readonly comments: Array<{
    siteId: string;
    key: string;
    id: string;
    body: string;
    author?: string;
    createdAt?: Date;
  }> = [];
  /** Status por projeto; projeto ausente usa os status do site. */
  readonly projectStatuses = new Map<string, TrackerStatus[]>();
  siteStatuses: TrackerStatus[] = [...FAKE_JIRA_STATUSES];
  /** Sites cujo token foi revogado depois de conectar. */
  readonly revokedSites = new Set<string>();
  readonly refreshes: string[] = [];
  readonly installations = new Map<string, { accountLogin: string; uninstalled: boolean }>();
  readonly repositories = new Map<string, GitRepository[]>();
  readonly files = new Map<string, GitFile>();
  /** Commit atual de cada branch: `<dono/nome>@<branch>` → sha. */
  readonly branchHeads = new Map<string, string>();
  readonly branches = new Set<string>();
  readonly pullRequests = new Map<
    string,
    PullRequest & { reviews: ReviewStatus[]; title?: string; body?: string }
  >();
  readonly reviewComments = new Map<string, ReviewComment[]>();
  /** Revisões de cada PR (`<dono/nome>#<número>`), como o revisor as enviou (feature 014). */
  readonly pullRequestReviews = new Map<string, FakeReview[]>();
  /** Operação do GitHub que o teste mandou recusar. */
  githubFailure: FakeGithubFailure | null = null;

  constructor(
    now: () => Date = () => new Date(),
    /** Pasta compartilhada das tarefas e dos comentários do Jira; ausente = memória. */
    readonly sharedDir?: string,
  ) {
    this.now = now;
  }

  /** Prepara uma tarefa num site. */
  seedIssue(siteId: string, issue: TrackerIssue): void {
    this.issues.set(`${siteId}/${issue.key}`, { ...issue, labels: [...issue.labels] });
  }

  /** O revisor envia uma revisão num PR (testes em memória; no e2e, o teste grava na pasta compartilhada). */
  addReview(repo: string, number: number, review: FakeReview): void {
    const key = `${repo}#${number}`;
    this.pullRequestReviews.set(key, [...(this.pullRequestReviews.get(key) ?? []), review]);
  }

  webhooksFor(siteId: string): FakeWebhook[] {
    return this.webhooks.filter((w) => w.siteId === siteId);
  }

  /** Grava um arquivo num ref (branch ou commit). */
  setFile(repo: string, ref: string, path: string, content: string): void {
    this.files.set(fileKey(repo, ref, path), {
      path,
      ref,
      content,
      sha: `blob-${repo}-${ref}-${path}`,
    });
  }

  /** Semeia os repositórios fixos numa instalação (só na primeira vez: os testes podem mudar o estado). */
  seedInstallationRepositories(installationId: string): void {
    if (this.repositories.has(installationId)) return;
    this.repositories.set(
      installationId,
      FAKE_GITHUB_REPOSITORIES.map((r) => ({
        id: r.id,
        fullName: r.fullName,
        defaultBranch: "main",
        private: true,
      })),
    );
    for (const repo of FAKE_GITHUB_REPOSITORIES) {
      this.branchHeads.set(`${repo.fullName}@main`, repo.head);
      if (repo.claudeMd !== null) {
        this.setFile(repo.fullName, "main", "CLAUDE.md", repo.claudeMd);
        this.setFile(repo.fullName, repo.head, "CLAUDE.md", repo.claudeMd);
      }
    }
    this.setFile(
      "acme/legacy",
      FAKE_GITHUB_COMMITS.legacyValidClaudeMd,
      "CLAUDE.md",
      claudeMd(CLAUDE_MD_SECTIONS),
    );
  }
}

interface ParsedToken {
  scenario: string;
  /** Espaço das tarefas na pasta compartilhada (`fake-ok.<espaço>`); sem ele, o padrão. */
  space: string;
  generation: number;
}

function parseToken(prefix: string, token: string): ParsedToken | null {
  const match = new RegExp(`^${prefix}:([a-z-]+)(?:\\.([a-z0-9]+))?:(\\d+)$`).exec(token);
  return match
    ? {
        scenario: match[1]!,
        space: match[2] ?? FAKE_JIRA_DEFAULT_SPACE,
        generation: Number(match[3]),
      }
    : null;
}

/** Código da conexão do Jira: `fake-<cenário>` ou `fake-<cenário>.<espaço>`. */
function jiraCode(code: string): { scenario: string; space: string | null } {
  const match = /^fake-([a-z-]+)(?:\.([a-z0-9]+))?$/.exec(code);
  if (!match) throw new IntegrationError("invalid_response", "Código inválido.");
  return { scenario: match[1]!, space: match[2] ?? null };
}

function scenarioFromCode(code: string): string {
  if (!code.startsWith("fake-")) throw new IntegrationError("invalid_response", "Código inválido.");
  return code.slice("fake-".length);
}

function callbackUrl(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

// ── Jira ──

/** Nome que o login na Atlassian (fake) devolve para a conta (`fake-link-ok.<conta>`, feature 016). */
export const fakeLinkAccountName = (accountId: string): string => `Conta ${accountId}`;

/** Conta que existe na Atlassian, mas não no site conectado (`fake-link-other-site`). */
const FAKE_OTHER_SITE_ACCOUNT = "fake-other-site-account";

/**
 * Login do próprio usuário (feature 016): `fake-link-ok.<conta>`, `fake-link-other-site` e `fake-link-error`
 * (Atlassian fora do ar na troca do code). Cancelar é `error=access_denied` na volta, como na conexão.
 */
export class FakeUserAccountLinker implements UserAccountLinker {
  constructor(private readonly redirectUri: string) {}

  authorizationUrl(state: string): string {
    return callbackUrl(this.redirectUri, { code: "fake-link-ok.fake-user", state });
  }

  async identify(code: string): Promise<ExternalAccount> {
    if (code === "fake-link-error") {
      throw new IntegrationError("unavailable", "Atlassian fora do ar (fake).");
    }
    const accountId =
      code === "fake-link-other-site"
        ? FAKE_OTHER_SITE_ACCOUNT
        : /^fake-link-ok\.(.+)$/.exec(code)?.[1];
    if (!accountId) throw new IntegrationError("invalid_response", "Código inválido.");
    return { accountId, displayName: fakeLinkAccountName(accountId) };
  }
}

export class FakeIssueTrackerAuthProvider implements IssueTrackerAuthProvider {
  readonly requiredScopes = JIRA_REQUIRED_SCOPES;

  constructor(
    private readonly state: FakeIntegrationsState,
    private readonly redirectUri: string,
  ) {}

  authorizationUrl(state: string): string {
    return callbackUrl(this.redirectUri, { code: "fake-ok", state });
  }

  async exchangeCode(code: string): Promise<{ tokens: OAuthTokens; sites: IssueTrackerSite[] }> {
    const { scenario, space } = jiraCode(code);
    if (scenario === "error") throw new IntegrationError("unavailable", "Jira fora do ar (fake).");
    if (
      !["ok", "missing-scopes", "revoked", "unavailable", "multiple-sites", "other-site"].includes(
        scenario,
      )
    ) {
      throw new IntegrationError("invalid_response", "Cenário desconhecido.");
    }
    const scopes =
      scenario === "missing-scopes"
        ? JIRA_REQUIRED_SCOPES.filter((s) => s !== "manage:jira-webhook")
        : [...JIRA_REQUIRED_SCOPES];
    const sites =
      scenario === "multiple-sites"
        ? [{ ...FAKE_JIRA_SITE }, { ...FAKE_JIRA_SECOND_SITE }]
        : scenario === "other-site"
          ? [{ ...FAKE_JIRA_SECOND_SITE }]
          : [{ ...FAKE_JIRA_SITE }];
    return { tokens: this.tokens(space ? `${scenario}.${space}` : scenario, 1, scopes), sites };
  }

  async refresh(refreshToken: string): Promise<OAuthTokens> {
    const parsed = parseToken("fake-refresh", refreshToken);
    if (!parsed || parsed.scenario === "revoked") {
      throw new IntegrationError("revoked", "Refresh token recusado.");
    }
    this.state.refreshes.push(refreshToken);
    const space = parsed.space === FAKE_JIRA_DEFAULT_SPACE ? "" : `.${parsed.space}`;
    return this.tokens(`${parsed.scenario}${space}`, parsed.generation + 1, [
      ...JIRA_REQUIRED_SCOPES,
    ]);
  }

  private tokens(scenario: string, generation: number, scopes: string[]): OAuthTokens {
    return {
      accessToken: `fake-access:${scenario}:${generation}`,
      refreshToken: `fake-refresh:${scenario}:${generation}`,
      expiresAt: new Date(this.state.now().getTime() + TOKEN_TTL_MS),
      scopes,
    };
  }
}

/** Conta da conexão do fake: quem `testConnection` devolve e quem assina os comentários feitos pela integração. */
const FAKE_COMMENT_AUTHOR = "Admin Acme";

export class FakeIssueTracker implements IssueTrackerProvider {
  constructor(
    private readonly state: FakeIntegrationsState,
    private readonly connection: IssueTrackerConnection,
    private readonly remoteIssues = false,
  ) {}

  private guard(): void {
    const token = parseToken("fake-access", this.connection.accessToken);
    if (
      !token ||
      token.scenario === "revoked" ||
      this.state.revokedSites.has(this.connection.siteId)
    ) {
      throw new IntegrationError("revoked", "Token revogado.");
    }
    if (token.scenario === "unavailable") {
      throw new IntegrationError("unavailable", "Jira fora do ar (fake).");
    }
  }

  private issueKey(key: string): string {
    return `${this.connection.siteId}/${key}`;
  }

  /** Pasta compartilhada desta conexão (o espaço vem do token); nula quando o estado fica na memória. */
  private shared(): FakeJiraSharedStore | null {
    if (!this.state.sharedDir) return null;
    const space = parseToken("fake-access", this.connection.accessToken)?.space;
    return new FakeJiraSharedStore(this.state.sharedDir, this.connection.siteId, space);
  }

  private issue(key: string): TrackerIssue {
    const shared = this.shared();
    const issue = shared ? shared.readIssue(key) : this.state.issues.get(this.issueKey(key));
    if (issue) return issue;
    if (!this.remoteIssues) throw new IntegrationError("not_found", "Tarefa não encontrada.");
    // Criada por outro processo (a API ou o teste): nasce aqui como uma tarefa nova do site.
    const first = this.state.siteStatuses[0]!;
    const created: TrackerIssue = {
      id: key,
      key,
      projectKey: key.split("-")[0]!,
      issueType: "Story",
      summary: key,
      description: "",
      status: { id: first.id, name: first.name },
      labels: [],
      priority: null,
      url: `${FAKE_JIRA_SITE.url}/browse/${key}`,
      assignee: null,
      updatedAt: this.state.now(),
    };
    this.save(created);
    return created;
  }

  /** Guarda a tarefa depois de uma mudança (na pasta compartilhada ou na memória). */
  private save(issue: TrackerIssue): void {
    const shared = this.shared();
    if (shared) shared.writeIssue(issue);
    else this.state.issues.set(this.issueKey(issue.key), issue);
  }

  async testConnection(): Promise<TrackerUser> {
    this.guard();
    return { accountId: "fake-account", displayName: FAKE_COMMENT_AUTHOR, email: null };
  }

  async findUser(accountId: string): Promise<TrackerUser | null> {
    this.guard();
    if (accountId === FAKE_OTHER_SITE_ACCOUNT) return null;
    return { accountId, displayName: fakeLinkAccountName(accountId), email: null };
  }

  async listStatuses(projectKey?: string): Promise<TrackerStatus[]> {
    this.guard();
    if (projectKey === undefined) return [...this.state.siteStatuses];
    const statuses = this.state.projectStatuses.get(projectKey);
    return [...(statuses ?? this.state.siteStatuses)];
  }

  async listAssignedIssues(
    user: { accountId: string },
    filters: IssueFilters = {},
  ): Promise<TrackerIssue[]> {
    this.guard();
    const prefix = `${this.connection.siteId}/`;
    const shared = this.shared();
    const all = shared
      ? shared.listIssues()
      : [...this.state.issues.entries()]
          .filter(([id]) => id.startsWith(prefix))
          .map(([, issue]) => issue);
    return all
      .filter((issue) => issue.assignee?.accountId === user.accountId)
      .filter((issue) => !filters.projectKeys || filters.projectKeys.includes(issue.projectKey))
      .filter((issue) => !filters.labels || filters.labels.every((l) => issue.labels.includes(l)))
      .filter((issue) => !filters.statusIds || filters.statusIds.includes(issue.status.id));
  }

  async getIssue(key: string): Promise<TrackerIssue> {
    this.guard();
    return { ...this.issue(key) };
  }

  async addComment(key: string, body: string): Promise<{ id: string }> {
    this.guard();
    const issue = this.issue(key);
    const id = randomUUID();
    const shared = this.shared();
    const createdAt = this.state.now();
    this.save({ ...issue, updatedAt: createdAt });
    // Quem comenta pela integração é a conta da conexão (a mesma de `testConnection`).
    const author = FAKE_COMMENT_AUTHOR;
    if (shared) shared.addComment(key, { id, body, author, createdAt: createdAt.toISOString() });
    else {
      this.state.comments.push({
        siteId: this.connection.siteId,
        key,
        id,
        body,
        author,
        createdAt,
      });
    }
    return { id };
  }

  async listComments(key: string, options: { limit?: number } = {}): Promise<TrackerComment[]> {
    this.guard();
    this.issue(key);
    const shared = this.shared();
    const all: TrackerComment[] = shared
      ? shared.comments(key).map((comment) => ({
          id: comment.id,
          author: comment.author ?? "",
          body: comment.body,
          createdAt: new Date(comment.createdAt ?? 0),
        }))
      : this.state.comments
          .filter((comment) => comment.siteId === this.connection.siteId && comment.key === key)
          .map((comment) => ({
            id: comment.id,
            author: comment.author ?? "",
            body: comment.body,
            createdAt: comment.createdAt ?? new Date(0),
          }));
    // Mais novos primeiro; com a mesma data, o gravado por último vem antes.
    return all
      .map((comment, index) => ({ comment, index }))
      .sort(
        (a, b) =>
          b.comment.createdAt.getTime() - a.comment.createdAt.getTime() || b.index - a.index,
      )
      .map(({ comment }) => comment)
      .slice(0, options.limit ?? TRACKER_COMMENTS_DEFAULT_LIMIT);
  }

  async transition(key: string, statusId: string): Promise<void> {
    this.guard();
    const issue = this.issue(key);
    const status = (
      this.state.projectStatuses.get(issue.projectKey) ?? this.state.siteStatuses
    ).find((s) => s.id === statusId);
    if (!status) throw new IntegrationError("transition_unavailable", "Status indisponível.");
    issue.status = { id: status.id, name: status.name };
    // Como o Jira: transição, labels e comentário também mudam o `updated` da tarefa.
    issue.updatedAt = this.state.now();
    this.save(issue);
  }

  async setLabels(key: string, labels: string[]): Promise<void> {
    this.guard();
    const issue = this.issue(key);
    issue.labels = [...labels];
    issue.updatedAt = this.state.now();
    this.save(issue);
  }

  validateTemplate(issue: TrackerIssue, requiredSections: string[]): TemplateValidation {
    return { missingSections: missingMarkdownSections(issue.description, requiredSections) };
  }

  async registerWebhook(input: { url: string; filter: string }): Promise<RegisteredWebhooks> {
    this.guard();
    const webhook: FakeWebhook = {
      id: String(randomInt(1, 2 ** 31)),
      siteId: this.connection.siteId,
      url: input.url,
      filter: input.filter,
      expiresAt: new Date(this.state.now().getTime() + WEBHOOK_TTL_MS),
    };
    this.state.webhooks.push(webhook);
    return { ids: [webhook.id], expiresAt: webhook.expiresAt };
  }

  async refreshWebhooks(ids: string[]): Promise<{ expiresAt: Date }> {
    this.guard();
    const expiresAt = new Date(this.state.now().getTime() + WEBHOOK_TTL_MS);
    for (const webhook of this.state.webhooksFor(this.connection.siteId)) {
      if (ids.includes(webhook.id)) webhook.expiresAt = expiresAt;
    }
    return { expiresAt };
  }

  async deleteWebhooks(ids: string[]): Promise<void> {
    this.guard();
    for (let i = this.state.webhooks.length - 1; i >= 0; i--) {
      const webhook = this.state.webhooks[i]!;
      if (webhook.siteId === this.connection.siteId && ids.includes(webhook.id)) {
        this.state.webhooks.splice(i, 1);
      }
    }
  }
}

// ── GitHub ──

export class FakeGitAuthProvider implements GitAuthProvider {
  readonly requiredPermissions = GITHUB_REQUIRED_PERMISSIONS;

  constructor(
    private readonly state: FakeIntegrationsState,
    private readonly redirectUri: string,
  ) {}

  installUrl(state: string): string {
    // Id aleatório: o banco de teste guarda dados entre execuções e a instalação é única entre tenants.
    return callbackUrl(this.redirectUri, {
      code: "fake-ok",
      installation_id: String(randomInt(100_000_000, 2 ** 31)),
      setup_action: "install",
      state,
    });
  }

  async verifyInstallationOwner(code: string, installationId: string): Promise<void> {
    const scenario = scenarioFromCode(code);
    if (scenario === "error")
      throw new IntegrationError("unavailable", "GitHub fora do ar (fake).");
    if (scenario === "not-owner") {
      throw new IntegrationError("not_installation_owner", "A instalação não é do usuário.");
    }
    if (scenario !== "ok") throw new IntegrationError("invalid_response", "Cenário desconhecido.");
    if (!this.state.installations.has(installationId)) {
      this.state.installations.set(installationId, {
        accountLogin: FAKE_GITHUB_ACCOUNT,
        uninstalled: false,
      });
    }
    this.state.seedInstallationRepositories(installationId);
  }

  async getInstallation(installationId: string): Promise<GitInstallation> {
    const installation = this.state.installations.get(installationId);
    if (!installation || installation.uninstalled) {
      throw new IntegrationError("not_found", "Instalação não encontrada.");
    }
    return {
      id: installationId,
      accountLogin: installation.accountLogin,
      accountType: "Organization",
      grantedPermissions: [
        "contents:write",
        "contents:read",
        "pull_requests:write",
        "pull_requests:read",
        "metadata:read",
      ],
    };
  }

  async uninstall(installationId: string): Promise<void> {
    const installation = this.state.installations.get(installationId);
    if (!installation || installation.uninstalled) {
      throw new IntegrationError("not_found", "Instalação não encontrada.");
    }
    installation.uninstalled = true;
  }
}

export class FakeGitProvider implements GitProvider {
  constructor(
    private readonly state: FakeIntegrationsState,
    private readonly connection: GitConnection,
    private readonly remoteInstallations = false,
  ) {}

  private guard(): void {
    const { installationId } = this.connection;
    if (this.remoteInstallations && !this.state.installations.has(installationId)) {
      // Conectada por outro processo: nasce aqui como na conexão, com os repositórios fixos.
      this.state.installations.set(installationId, {
        accountLogin: FAKE_GITHUB_ACCOUNT,
        uninstalled: false,
      });
      this.state.seedInstallationRepositories(installationId);
    }
    const installation = this.state.installations.get(this.connection.installationId);
    if (!installation || installation.uninstalled) {
      throw new IntegrationError("revoked", "App desinstalado.");
    }
  }

  private repo(fullName: string): GitRepository {
    const repo = (this.state.repositories.get(this.connection.installationId) ?? []).find(
      (r) => r.fullName === fullName,
    );
    if (!repo) throw new IntegrationError("not_found", "Repositório não encontrado.");
    return repo;
  }

  private pr(repo: string, number: number) {
    this.hydrate(repo);
    const pr = this.state.pullRequests.get(`${repo}#${number}`);
    if (!pr) throw new IntegrationError("not_found", "PR não encontrado.");
    return pr;
  }

  /** Pasta compartilhada dos PRs deste repositório nesta instalação (e2e); nula com o estado na memória. */
  private store(repo: string): FakeGithubSharedStore | null {
    return this.state.sharedDir
      ? new FakeGithubSharedStore(this.state.sharedDir, this.connection.installationId, repo)
      : null;
  }

  private pullsOf(repo: string) {
    return [...this.state.pullRequests.entries()].filter(([key]) => key.startsWith(`${repo}#`));
  }

  /**
   * Com a pasta compartilhada, os PRs do repositório na memória passam a ser os do arquivo desta instalação
   * (outro processo, ou o teste, pode ter mudado o arquivo; e a mesma chave serve a instalações diferentes).
   */
  private hydrate(repo: string): void {
    const store = this.store(repo);
    if (!store) return;
    for (const [key] of this.pullsOf(repo)) this.state.pullRequests.delete(key);
    for (const pull of store.pullRequests()) {
      const { title, body, ...pr } = pull;
      this.state.pullRequests.set(`${repo}#${pull.number}`, { ...pr, title, body, reviews: [] });
    }
  }

  private flush(repo: string): void {
    this.store(repo)?.savePullRequests(
      this.pullsOf(repo).map(([, pr]) => ({
        id: pr.id,
        number: pr.number,
        url: pr.url,
        draft: pr.draft,
        state: pr.state,
        head: pr.head,
        base: pr.base,
        title: pr.title ?? "",
        body: pr.body ?? "",
      })),
    );
  }

  private failIf(repo: string, operation: FakeGithubFailure): void {
    const failure = this.store(repo)?.failure() ?? this.state.githubFailure;
    if (failure === operation) {
      throw new IntegrationError("invalid_response", "GitHub recusou a operação (fake).");
    }
  }

  private toPullRequest(pr: PullRequest): PullRequest {
    const { id, number, url, draft, state, head, base } = pr;
    return { id, number, url, draft, state, head, base };
  }

  async listRepositories(): Promise<GitRepository[]> {
    this.guard();
    return [...(this.state.repositories.get(this.connection.installationId) ?? [])];
  }

  async getFile(repo: string, path: string, ref: string): Promise<GitFile | null> {
    this.guard();
    this.repo(repo);
    return this.state.files.get(fileKey(repo, ref, path)) ?? null;
  }

  async getBranchHead(repo: string, branch: string): Promise<string> {
    this.guard();
    this.repo(repo);
    const sha =
      this.store(repo)?.branchHead(branch) ?? this.state.branchHeads.get(`${repo}@${branch}`);
    if (!sha) throw new IntegrationError("not_found", "Branch não encontrado.");
    return sha;
  }

  async createBranch(repo: string, input: { name: string; fromRef: string }): Promise<void> {
    this.guard();
    this.repo(repo);
    this.state.branches.add(`${repo}@${input.name}`);
  }

  async openPullRequest(
    repo: string,
    input: { title: string; body: string; head: string; base: string; draft: boolean },
  ): Promise<PullRequest> {
    this.guard();
    this.repo(repo);
    this.failIf(repo, "open_pull_request");
    this.hydrate(repo);
    // Como o GitHub: um PR aberto por branch de origem.
    if (this.pullsOf(repo).some(([, pr]) => pr.state === "open" && pr.head === input.head)) {
      throw new IntegrationError("invalid_response", "Já existe um PR aberto desta branch (fake).");
    }
    const number = this.pullsOf(repo).length + 1;
    const pr: PullRequest = {
      id: `PR_fake_${this.connection.installationId}_${number}`,
      number,
      url: `https://github.com/${repo}/pull/${number}`,
      draft: input.draft,
      state: "open",
      head: input.head,
      base: input.base,
    };
    this.state.pullRequests.set(`${repo}#${number}`, {
      ...pr,
      title: input.title,
      body: input.body,
      reviews: [],
    });
    this.flush(repo);
    return pr;
  }

  async findOpenPullRequest(repo: string, head: string): Promise<PullRequest | null> {
    this.guard();
    this.repo(repo);
    this.hydrate(repo);
    const found = this.pullsOf(repo).find(([, pr]) => pr.state === "open" && pr.head === head);
    return found ? this.toPullRequest(found[1]) : null;
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequest> {
    this.guard();
    return this.toPullRequest(this.pr(repo, number));
  }

  async updatePullRequest(
    repo: string,
    number: number,
    input: { title: string; body: string },
  ): Promise<void> {
    this.guard();
    Object.assign(this.pr(repo, number), { title: input.title, body: input.body });
    this.flush(repo);
  }

  async markReadyForReview(repo: string, number: number): Promise<void> {
    this.guard();
    this.failIf(repo, "mark_ready_for_review");
    const pr = this.pr(repo, number);
    if (pr.state !== "open") {
      throw new IntegrationError("invalid_response", "O PR não está aberto (fake).");
    }
    pr.draft = false;
    this.flush(repo);
  }

  async convertToDraft(repo: string, number: number): Promise<void> {
    this.guard();
    const pr = this.pr(repo, number);
    if (pr.state !== "open") {
      throw new IntegrationError("invalid_response", "O PR não está aberto (fake).");
    }
    pr.draft = true;
    this.flush(repo);
  }

  async getReview(repo: string, number: number, reviewId: string): Promise<PullRequestReview> {
    this.guard();
    this.failIf(repo, "get_review");
    this.pr(repo, number);
    const reviews =
      this.store(repo)?.reviews(number) ??
      this.state.pullRequestReviews.get(`${repo}#${number}`) ??
      [];
    const review = reviews.find((item) => item.id === reviewId);
    if (!review) throw new IntegrationError("not_found", "Revisão não encontrada.");
    return {
      id: review.id,
      state: review.state,
      author: review.author,
      body: review.body,
      url: review.url,
      submittedAt: new Date(review.submittedAt),
      comments: review.comments.map((comment) => ({
        ...comment,
        createdAt: new Date(comment.createdAt),
      })),
    };
  }

  async getReviewStatus(repo: string, number: number): Promise<ReviewStatus> {
    this.guard();
    const { reviews } = this.pr(repo, number);
    if (reviews.includes("changes_requested")) return "changes_requested";
    return reviews.includes("approved") ? "approved" : "pending";
  }

  async listReviewComments(repo: string, number: number): Promise<ReviewComment[]> {
    this.guard();
    this.pr(repo, number);
    return [...(this.state.reviewComments.get(`${repo}#${number}`) ?? [])];
  }
}

// ── Conjunto ──

export class FakeIntegrations {
  readonly state: FakeIntegrationsState;
  readonly issueTrackerAuth: FakeIssueTrackerAuthProvider;
  readonly accountLinkers: { jira: FakeUserAccountLinker };
  readonly gitAuth: FakeGitAuthProvider;
  readonly issueTracker: IssueTrackerProviderFactory;
  readonly git: GitProviderFactory;

  constructor(options: FakeIntegrationsOptions) {
    this.state = new FakeIntegrationsState(options.now, options.sharedDir);
    this.issueTrackerAuth = new FakeIssueTrackerAuthProvider(this.state, options.jiraRedirectUri);
    this.accountLinkers = { jira: new FakeUserAccountLinker(options.jiraRedirectUri) };
    this.gitAuth = new FakeGitAuthProvider(this.state, options.githubRedirectUri);
    this.issueTracker = {
      create: (connection) =>
        new FakeIssueTracker(this.state, connection, options.remoteInstallations ?? false),
    };
    this.git = {
      create: (connection) =>
        new FakeGitProvider(this.state, connection, options.remoteInstallations ?? false),
    };
  }
}
