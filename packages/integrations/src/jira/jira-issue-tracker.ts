// Jira Cloud REST v3 por OAuth 2.0 (3LO): https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/...
// Webhooks dinâmicos: https://developer.atlassian.com/cloud/jira/platform/webhooks/#registering-a-webhook-using-the-rest-api--for-connect-and-oauth-2-0-apps-
import { IntegrationError, isIntegrationError } from "../errors.js";
import { HttpClient, type HttpOptions } from "../http.js";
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
  type TrackerStatusCategory,
  type TrackerUser,
} from "../issue-tracker/issue-tracker-provider.js";
import { missingMarkdownSections } from "../issue-tracker/template-sections.js";
import { adfToText, textToAdf } from "./adf.js";
import { ATLASSIAN_API_URL } from "./jira-auth.js";
import { assignedIssuesJql } from "./jql.js";

/** Webhooks dinâmicos expiram 30 dias depois do registro ou da última renovação. */
export const JIRA_WEBHOOK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Recusa do Jira ao registrar um webhook com URL diferente da que a conta já usa (conferido em 2026-12-10). */
const JIRA_SINGLE_URL_ERROR = /only a single url per user/i;

export const JIRA_WEBHOOK_EVENTS = ["jira:issue_created", "jira:issue_updated"] as const;

const ISSUE_FIELDS = [
  "summary",
  "description",
  "status",
  "labels",
  "assignee",
  "project",
  "issuetype",
  "priority",
  "updated",
];
const SEARCH_PAGE_SIZE = 100;
const SEARCH_MAX_RESULTS = 500;

interface JiraStatus {
  id?: string;
  name?: string;
  statusCategory?: { key?: string };
  /** Status de projeto gerenciado pela equipe: `{ type: "PROJECT", project: { id } }`. */
  scope?: { type?: string; project?: { id?: string } };
}

/** Páginas de `/project/search` lidas para dar nome aos projetos dos status (50 projetos por página). */
const JIRA_PROJECT_PAGES = 10;

interface JiraUser {
  accountId?: string;
  displayName?: string;
  emailAddress?: string;
}

interface JiraIssue {
  id?: string;
  key?: string;
  fields?: {
    summary?: string;
    description?: unknown;
    status?: { id?: string; name?: string };
    labels?: string[];
    assignee?: JiraUser | null;
    project?: { key?: string };
    issuetype?: { name?: string };
    priority?: { name?: string } | null;
    updated?: string;
  };
}

const CATEGORY: Record<string, TrackerStatusCategory> = {
  new: "todo",
  indeterminate: "in_progress",
  done: "done",
};

const toStatus = (status: JiraStatus): TrackerStatus | null =>
  status.id && status.name
    ? {
        id: status.id,
        name: status.name,
        category: CATEGORY[status.statusCategory?.key ?? ""] ?? "unknown",
      }
    : null;

const toUser = (user: JiraUser | null | undefined): TrackerUser | null =>
  user?.accountId
    ? {
        accountId: user.accountId,
        displayName: user.displayName ?? user.accountId,
        email: user.emailAddress ?? null,
      }
    : null;

function toIssue(issue: JiraIssue, siteUrl: string): TrackerIssue {
  const fields = issue.fields;
  if (!issue.id || !issue.key || !fields?.status?.id || !fields.project?.key) {
    throw new IntegrationError("invalid_response", "Jira devolveu uma tarefa incompleta.");
  }
  return {
    id: issue.id,
    key: issue.key,
    projectKey: fields.project.key,
    issueType: fields.issuetype?.name ?? "",
    summary: fields.summary ?? "",
    description: adfToText(fields.description),
    status: { id: fields.status.id, name: fields.status.name ?? fields.status.id },
    labels: fields.labels ?? [],
    priority: fields.priority?.name ?? null,
    url: `${siteUrl}/browse/${issue.key}`,
    assignee: toUser(fields.assignee),
    updatedAt: new Date(fields.updated ?? 0),
  };
}

export interface JiraIssueTrackerOptions extends HttpOptions {
  now?: () => Date;
}

export class JiraIssueTracker implements IssueTrackerProvider {
  private readonly http: HttpClient;
  private readonly base: string;
  private readonly now: () => Date;
  /** Endereço do site no navegador, sem a barra final. */
  private readonly siteUrl: string;

  constructor(
    private readonly connection: IssueTrackerConnection,
    options: JiraIssueTrackerOptions = {},
  ) {
    this.http = new HttpClient("Jira", options);
    this.base = `${ATLASSIAN_API_URL}/ex/jira/${encodeURIComponent(connection.siteId)}/rest/api/3`;
    this.now = options.now ?? (() => new Date());
    this.siteUrl = (connection.siteUrl ?? "").replace(/\/+$/, "");
  }

  private call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.http.json<T>(`${this.base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.connection.accessToken}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private issuePath(key: string, suffix = ""): string {
    return `/issue/${encodeURIComponent(key)}${suffix}`;
  }

  async testConnection(): Promise<TrackerUser> {
    const user = toUser(await this.call<JiraUser>("GET", "/myself"));
    if (!user) throw new IntegrationError("invalid_response", "Jira não devolveu o usuário.");
    return user;
  }

  async findUser(accountId: string): Promise<TrackerUser | null> {
    let user: JiraUser & { active?: boolean; accountType?: string };
    try {
      user = await this.call("GET", `/user?${new URLSearchParams({ accountId })}`);
    } catch (error) {
      if (isIntegrationError(error, "not_found")) return null;
      throw error;
    }
    // Conta de app ou de cliente do portal de atendimento não é de quem trabalha no site.
    return user?.active === true && user.accountType === "atlassian" ? toUser(user) : null;
  }

  async listStatuses(projectKey?: string): Promise<TrackerStatus[]> {
    const raw =
      projectKey === undefined
        ? await this.call<JiraStatus[]>("GET", "/status")
        : (
            await this.call<Array<{ statuses?: JiraStatus[] }>>(
              "GET",
              `/project/${encodeURIComponent(projectKey)}/statuses`,
            )
          ).flatMap((issueType) => issueType.statuses ?? []);
    const list = Array.isArray(raw) ? raw : [];
    // Só a lista do site mistura status de projetos diferentes (dois "Concluído", por exemplo).
    const projects =
      projectKey === undefined && list.some((status) => status.scope?.project?.id)
        ? await this.projectsById()
        : new Map<string, { key: string; name: string }>();
    const byId = new Map<string, TrackerStatus>();
    for (const status of list) {
      const parsed = toStatus(status);
      if (!parsed || byId.has(parsed.id)) continue;
      const project = projects.get(status.scope?.project?.id ?? "");
      byId.set(parsed.id, project ? { ...parsed, project } : parsed);
    }
    return [...byId.values()];
  }

  /**
   * Chave e nome dos projetos que a conta enxerga, pelo id. É só para dar contexto à lista de status: se a
   * consulta falhar, a lista sai sem os projetos.
   */
  private async projectsById(): Promise<Map<string, { key: string; name: string }>> {
    const projects = new Map<string, { key: string; name: string }>();
    try {
      for (let page = 0; page < JIRA_PROJECT_PAGES; page += 1) {
        const result = await this.call<{
          isLast?: boolean;
          values?: Array<{ id?: string; key?: string; name?: string }>;
        }>("GET", `/project/search?startAt=${page * 50}&maxResults=50`);
        const values = result.values ?? [];
        for (const project of values) {
          if (project.id && project.key) {
            projects.set(project.id, { key: project.key, name: project.name ?? project.key });
          }
        }
        if (result.isLast !== false || values.length === 0) break;
      }
    } catch (error) {
      if (!isIntegrationError(error)) throw error;
    }
    return projects;
  }

  async listAssignedIssues(
    user: { accountId: string },
    filters: IssueFilters = {},
  ): Promise<TrackerIssue[]> {
    const siteUrl = this.requireSiteUrl();
    const jql = assignedIssuesJql(user.accountId, filters);
    const issues: TrackerIssue[] = [];
    let nextPageToken: string | undefined;
    do {
      const page = await this.call<{ issues?: JiraIssue[]; nextPageToken?: string }>(
        "POST",
        "/search/jql",
        { jql, fields: ISSUE_FIELDS, maxResults: SEARCH_PAGE_SIZE, nextPageToken },
      );
      issues.push(...(page.issues ?? []).map((issue) => toIssue(issue, siteUrl)));
      nextPageToken = page.nextPageToken;
    } while (nextPageToken && issues.length < SEARCH_MAX_RESULTS);
    return issues.slice(0, SEARCH_MAX_RESULTS);
  }

  async getIssue(key: string): Promise<TrackerIssue> {
    const siteUrl = this.requireSiteUrl();
    return toIssue(
      await this.call<JiraIssue>("GET", this.issuePath(key, `?fields=${ISSUE_FIELDS.join(",")}`)),
      siteUrl,
    );
  }

  /** Endereço do site para montar `TrackerIssue.url`; sem ele, erro de programação (nunca endereço relativo). */
  private requireSiteUrl(): string {
    if (!this.siteUrl) {
      throw new Error("JiraIssueTracker: siteUrl é obrigatório para ler tarefas.");
    }
    return this.siteUrl;
  }

  async addComment(key: string, body: string): Promise<{ id: string }> {
    const comment = await this.call<{ id?: string }>("POST", this.issuePath(key, "/comment"), {
      body: textToAdf(body),
    });
    if (!comment?.id)
      throw new IntegrationError("invalid_response", "Jira não devolveu o comentário.");
    return { id: comment.id };
  }

  async listComments(key: string, options: { limit?: number } = {}): Promise<TrackerComment[]> {
    const limit = options.limit ?? TRACKER_COMMENTS_DEFAULT_LIMIT;
    const page = await this.call<{
      comments?: Array<{
        id?: string;
        author?: JiraUser | null;
        body?: unknown;
        created?: string;
        visibility?: unknown;
      }>;
    }>("GET", this.issuePath(key, `/comment?orderBy=-created&maxResults=${limit}`));
    // Comentário restrito a um papel ou grupo do Jira (`visibility`) fica de fora: o dev pode não enxergá-lo
    // no Jira, e a conta da integração enxerga (spec 011, P10).
    return (page?.comments ?? [])
      .filter((comment) => comment.id && !comment.visibility)
      .slice(0, limit)
      .map((comment) => ({
        id: comment.id!,
        author: comment.author?.displayName ?? "",
        body: adfToText(comment.body),
        createdAt: commentDate(comment.created),
      }));
  }

  async transition(key: string, statusId: string): Promise<void> {
    const { transitions } = await this.call<{
      transitions?: Array<{ id?: string; to?: { id?: string } }>;
    }>("GET", this.issuePath(key, "/transitions"));
    const transition = (transitions ?? []).find((t) => t.to?.id === statusId && t.id);
    if (!transition) {
      throw new IntegrationError("transition_unavailable", "Não há transição para o status.");
    }
    await this.call("POST", this.issuePath(key, "/transitions"), {
      transition: { id: transition.id },
    });
  }

  async setLabels(key: string, labels: string[]): Promise<void> {
    await this.call("PUT", this.issuePath(key), { fields: { labels } });
  }

  validateTemplate(issue: TrackerIssue, requiredSections: string[]): TemplateValidation {
    return { missingSections: missingMarkdownSections(issue.description, requiredSections) };
  }

  async registerWebhook(input: { url: string; filter: string }): Promise<RegisteredWebhooks> {
    const result = await this.call<{
      webhookRegistrationResult?: Array<{ createdWebhookId?: number; errors?: string[] }>;
    }>("POST", "/webhook", {
      url: input.url,
      webhooks: [{ events: [...JIRA_WEBHOOK_EVENTS], jqlFilter: input.filter }],
    });
    const results = result.webhookRegistrationResult ?? [];
    const ids = results
      .map((r) => r.createdWebhookId)
      .filter((id): id is number => typeof id === "number")
      .map(String);
    if (ids.length === 0) {
      // Uma URL por conta e app: já existe webhook desta conta com outra URL (o texto do Jira traz essa URL
      // e não vai para a mensagem do erro).
      if (results.some((r) => r.errors?.some((e) => JIRA_SINGLE_URL_ERROR.test(e)))) {
        throw new IntegrationError(
          "webhook_url_conflict",
          "A conta do Jira já tem um webhook registrado com outra URL.",
        );
      }
      // O Jira recusa filtros com campos/operadores não suportados em webhooks dinâmicos.
      throw new IntegrationError("invalid_response", "Jira não registrou o webhook.");
    }
    return { ids, expiresAt: new Date(this.now().getTime() + JIRA_WEBHOOK_TTL_MS) };
  }

  async refreshWebhooks(ids: string[]): Promise<{ expiresAt: Date }> {
    const result = await this.call<{ expirationDate?: string }>("PUT", "/webhook/refresh", {
      webhookIds: ids.map(Number),
    });
    const expiresAt = result.expirationDate ? new Date(result.expirationDate) : null;
    return {
      expiresAt:
        expiresAt && !Number.isNaN(expiresAt.getTime())
          ? expiresAt
          : new Date(this.now().getTime() + JIRA_WEBHOOK_TTL_MS),
    };
  }

  async deleteWebhooks(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.call("DELETE", "/webhook", { webhookIds: ids.map(Number) });
  }
}

export class JiraIssueTrackerFactory implements IssueTrackerProviderFactory {
  constructor(private readonly options: JiraIssueTrackerOptions = {}) {}

  create(connection: IssueTrackerConnection): IssueTrackerProvider {
    return new JiraIssueTracker(connection, this.options);
  }
}

/**
 * Data de um comentário do Jira. Ausente ou fora do formato vira a época (1970): uma data inválida derrubaria
 * quem a serializa (`toISOString`), e o comentário em si continua útil.
 */
function commentDate(value: string | undefined): Date {
  const date = new Date(value ?? 0);
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}
