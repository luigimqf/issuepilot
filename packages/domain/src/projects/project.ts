// Projeto: edição, arquivamento e o efeito no webhook do Jira (filtro `project IN (<chaves dos projetos
// não arquivados>)`, spec 002/003). Sem I/O.

export type ProjectEventType =
  | "project.created"
  | "project.updated"
  | "project.archived"
  | "project.unarchived"
  | "repository.linked"
  | "repository.unlinked"
  | "repository.claude_md_checked";

export interface ProjectState {
  name: string;
  issueTrackerProjectKey: string | null;
  archived: boolean;
}

/** Corpo do PATCH: chave omitida = sem mudança; `null` = remove. */
export interface ProjectUpdateInput {
  name: string;
  issueTrackerProjectKey?: string | null;
  archived?: boolean;
}

export interface ProjectUpdatePlan {
  changes: Partial<ProjectState>;
  events: Array<"project.updated" | "project.archived" | "project.unarchived">;
  /** O conjunto de chaves do filtro do webhook do Jira mudou. */
  syncJiraWebhook: boolean;
}

/** Chave que o projeto põe no filtro do webhook (arquivado não entra). */
const webhookKey = (project: ProjectState) =>
  project.archived ? null : project.issueTrackerProjectKey;

export function planProjectUpdate(
  current: ProjectState,
  input: ProjectUpdateInput,
): ProjectUpdatePlan {
  const changes: Partial<ProjectState> = {};
  if (input.name !== current.name) changes.name = input.name;
  if (
    input.issueTrackerProjectKey !== undefined &&
    input.issueTrackerProjectKey !== current.issueTrackerProjectKey
  ) {
    changes.issueTrackerProjectKey = input.issueTrackerProjectKey;
  }
  if (input.archived !== undefined && input.archived !== current.archived) {
    changes.archived = input.archived;
  }

  const events: ProjectUpdatePlan["events"] = [];
  if ("name" in changes || "issueTrackerProjectKey" in changes) events.push("project.updated");
  if (changes.archived === true) events.push("project.archived");
  if (changes.archived === false) events.push("project.unarchived");

  const next = { ...current, ...changes };
  return { changes, events, syncJiraWebhook: webhookKey(current) !== webhookKey(next) };
}
