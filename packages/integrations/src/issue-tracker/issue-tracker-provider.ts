// Ferramenta de tarefas (Jira no MVP). A API e o worker dependem só desta interface; o adapter Jira e o
// fake a implementam. Uma instância vale para uma conexão (site + token já renovado): quem cria é a
// `IssueTrackerProviderFactory`, chamada depois de abrir e, se preciso, renovar as credenciais.

export interface IssueTrackerConnection {
  /** Id do site no fornecedor (Jira: `cloudId`). */
  siteId: string;
  accessToken: string;
  /**
   * Endereço do site para quem usa o navegador (Jira: `https://acme.atlassian.net`); monta `TrackerIssue.url`.
   * Obrigatório para ler tarefas (`getIssue`, `listAssignedIssues`): sem ele, o adapter recusa em vez de
   * devolver um endereço relativo. Quem só mexe em webhooks ou status pode omitir.
   */
  siteUrl?: string;
}

export type TrackerStatusCategory = "todo" | "in_progress" | "done" | "unknown";

export interface TrackerStatus {
  id: string;
  name: string;
  category: TrackerStatusCategory;
  /**
   * Projeto dono do status, quando ele pertence a um só projeto (no Jira, projetos gerenciados pela equipe
   * têm status próprios, e o site pode ter mais de um com o mesmo nome). Ausente em status do site.
   */
  project?: { key: string; name: string };
}

export interface TrackerUser {
  accountId: string;
  displayName: string;
  email: string | null;
}

export interface TrackerIssue {
  id: string;
  key: string;
  projectKey: string;
  issueType: string;
  summary: string;
  /** Descrição em texto, com os títulos de seção em linhas próprias (o adapter converte o formato do fornecedor). */
  description: string;
  status: { id: string; name: string };
  labels: string[];
  /** Nome da prioridade no fornecedor; nulo quando a tarefa não tem. */
  priority: string | null;
  /** Endereço da tarefa no navegador. */
  url: string;
  assignee: TrackerUser | null;
  updatedAt: Date;
}

export interface IssueFilters {
  projectKeys?: string[];
  labels?: string[];
  statusIds?: string[];
}

export interface TemplateValidation {
  /** Seções obrigatórias do template que não aparecem (ou estão vazias) na descrição. */
  missingSections: string[];
}

export interface RegisteredWebhooks {
  ids: string[];
  expiresAt: Date;
}

export interface IssueTrackerProvider {
  /** Chamada barata que prova que o token funciona; devolve quem é o usuário da conexão. */
  testConnection(): Promise<TrackerUser>;
  /** Status de um projeto ou, sem `projectKey`, de todo o site. */
  listStatuses(projectKey?: string): Promise<TrackerStatus[]>;
  listAssignedIssues(user: { accountId: string }, filters?: IssueFilters): Promise<TrackerIssue[]>;
  /** `IntegrationError("not_found")` se a tarefa não existe ou não é visível. */
  getIssue(key: string): Promise<TrackerIssue>;
  addComment(key: string, body: string): Promise<{ id: string }>;
  /** Leva a tarefa ao status; `IntegrationError("transition_unavailable")` se o workflow não permite. */
  transition(key: string, statusId: string): Promise<void>;
  /** Substitui as labels da tarefa. */
  setLabels(key: string, labels: string[]): Promise<void>;
  /** Confere as seções obrigatórias do template na descrição (MVP: seções com títulos iguais aos campos). */
  validateTemplate(issue: TrackerIssue, requiredSections: string[]): TemplateValidation;
  /**
   * Registra o webhook de tarefas criadas/alteradas que casam com `filter` (Jira: JQL), entregues em `url`.
   * Um webhook registrado não se edita: mudar o filtro é apagar e registrar de novo.
   */
  registerWebhook(input: { url: string; filter: string }): Promise<RegisteredWebhooks>;
  /** Estende a validade dos webhooks (Jira: expiram em 30 dias). */
  refreshWebhooks(ids: string[]): Promise<{ expiresAt: Date }>;
  deleteWebhooks(ids: string[]): Promise<void>;
}

export interface IssueTrackerProviderFactory {
  create(connection: IssueTrackerConnection): IssueTrackerProvider;
}
