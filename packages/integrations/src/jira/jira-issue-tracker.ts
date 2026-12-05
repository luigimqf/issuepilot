// Jira Cloud REST v3 por OAuth 2.0 (3LO): https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/...
// Webhooks dinâmicos: https://developer.atlassian.com/cloud/jira/platform/webhooks/#registering-a-webhook-using-the-rest-api--for-connect-and-oauth-2-0-apps-
import { IntegrationError } from "../errors.js";
import { HttpClient, type HttpOptions } from "../http.js";
import type {
  IssueFilters,
  IssueTrackerConnection,
  IssueTrackerProvider,
  IssueTrackerProviderFactory,
  RegisteredWebhooks,
  TemplateValidation,
  TrackerIssue,
  TrackerStatus,
  TrackerStatusCategory,
  TrackerUser,
} from "../issue-tracker/issue-tracker-provider.js";
import { missingMarkdownSections } from "../issue-tracker/template-sections.js";
import { adfToText, textToAdf } from "./adf.js";
import { ATLASSIAN_API_URL } from "./jira-auth.js";
import { assignedIssuesJql } from "./jql.js";

/** Webhooks dinâmicos expiram 30 dias depois do registro ou da última renovação. */
export const JIRA_WEBHOOK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const JIRA_WEBHOOK_EVENTS = ["jira:issue_created", "jira:issue_updated"] as const;

const ISSUE_FIELDS = [
  "summary",
  "description",
  "status",
  "labels",
  "assignee",
  "project",
  "issuetype",
  "updated",
];
const SEARCH_PAGE_SIZE = 100;
const SEARCH_MAX_RESULTS = 500;

interface JiraStatus {
  id?: string;
  name?: string;
  statusCategory?: { key?: string };
}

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

function toIssue(issue: JiraIssue): TrackerIssue {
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

  constructor(
    private readonly connection: IssueTrackerConnection,
    options: JiraIssueTrackerOptions = {},
  ) {
    this.http = new HttpClient("Jira", options);
    this.base = `${ATLASSIAN_API_URL}/ex/jira/${encodeURIComponent(connection.siteId)}/rest/api/3`;
    this.now = options.now ?? (() => new Date());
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
    const byId = new Map<string, TrackerStatus>();
    for (const status of Array.isArray(raw) ? raw : []) {
      const parsed = toStatus(status);
      if (parsed && !byId.has(parsed.id)) byId.set(parsed.id, parsed);
    }
    return [...byId.values()];
  }

  async listAssignedIssues(
    user: { accountId: string },
    filters: IssueFilters = {},
  ): Promise<TrackerIssue[]> {
    const jql = assignedIssuesJql(user.accountId, filters);
    const issues: TrackerIssue[] = [];
    let nextPageToken: string | undefined;
    do {
      const page = await this.call<{ issues?: JiraIssue[]; nextPageToken?: string }>(
        "POST",
        "/search/jql",
        { jql, fields: ISSUE_FIELDS, maxResults: SEARCH_PAGE_SIZE, nextPageToken },
      );
      issues.push(...(page.issues ?? []).map(toIssue));
      nextPageToken = page.nextPageToken;
    } while (nextPageToken && issues.length < SEARCH_MAX_RESULTS);
    return issues.slice(0, SEARCH_MAX_RESULTS);
  }

  async getIssue(key: string): Promise<TrackerIssue> {
    return toIssue(
      await this.call<JiraIssue>("GET", this.issuePath(key, `?fields=${ISSUE_FIELDS.join(",")}`)),
    );
  }

  async addComment(key: string, body: string): Promise<{ id: string }> {
    const comment = await this.call<{ id?: string }>("POST", this.issuePath(key, "/comment"), {
      body: textToAdf(body),
    });
    if (!comment?.id)
      throw new IntegrationError("invalid_response", "Jira não devolveu o comentário.");
    return { id: comment.id };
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
    const ids = (result.webhookRegistrationResult ?? [])
      .map((r) => r.createdWebhookId)
      .filter((id): id is number => typeof id === "number")
      .map(String);
    if (ids.length === 0) {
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
