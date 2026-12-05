import type {
  Integration,
  IssueTrackerStatus,
  Project,
  StatusMapping,
} from "@issue-pilot/contracts";
import { can } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import {
  StatusMappingScreen,
  type JiraAvailability,
  type ScopeProject,
} from "./status-mapping-screen";

export const metadata = { title: "Mapeamento de status — issue-pilot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PAGE_SIZE = 100;

/** Projetos ativos que o usuário enxerga (a API filtra pelo acesso). */
async function activeProjects(): Promise<Project[]> {
  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const listed = await apiFetch<{ data: Project[]; meta: { total: number } }>(
      `/projects?pageSize=${PAGE_SIZE}&page=${page}`,
    );
    if (!listed.ok) throw new Error("Não foi possível carregar os projetos.");
    projects.push(...listed.data.data);
    if (projects.length >= listed.data.meta.total || listed.data.data.length === 0) break;
  }
  return projects;
}

/**
 * Tela Mapeamento de status (RF-006; mockup design/telas/mapeamento-de-status.html): padrão da empresa ou,
 * com `?projeto=<id>`, as sobreposições de um projeto ativo (feature 003).
 */
export default async function StatusMappingPage({ searchParams }: { searchParams: SearchParams }) {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { me } = result;
  if (!can(me.permissions, "status_mappings.manage")) {
    return <p className="text-muted-foreground">Você não tem permissão para esta ação.</p>;
  }

  const params = await searchParams;
  const projects = await activeProjects();
  const project = projects.find((p) => p.id === params.projeto) ?? null;

  const [tenantMappings, projectMappings, integrations] = await Promise.all([
    apiFetch<{ data: StatusMapping[] }>("/status-mappings"),
    project
      ? apiFetch<{ data: StatusMapping[] }>(`/status-mappings?projectId=${project.id}`)
      : null,
    apiFetch<{ data: Integration[] }>("/integrations"),
  ]);
  if (!tenantMappings.ok || (projectMappings && !projectMappings.ok) || !integrations.ok) {
    throw new Error("Não foi possível carregar o mapeamento de status.");
  }

  const jira = integrations.data.data.find((i) => i.provider === "jira");
  let availability: JiraAvailability = { kind: "disconnected" };
  let statuses: IssueTrackerStatus[] = [];
  if (jira && jira.status !== "disconnected") {
    // No projeto com chave, os status vêm do workflow daquele projeto do Jira.
    const key = project?.issueTrackerProjectKey;
    const listed = await apiFetch<{ data: IssueTrackerStatus[] }>(
      `/integrations/issue-tracker/statuses${key ? `?projectKey=${encodeURIComponent(key)}` : ""}`,
    );
    if (listed.ok) {
      availability = { kind: "available" };
      statuses = listed.data.data;
    } else {
      availability = { kind: "unavailable", message: listed.error.message };
    }
  }

  const scopeProjects: ScopeProject[] = projects.map((p) => ({
    id: p.id,
    name: p.name,
    key: p.issueTrackerProjectKey ?? null,
  }));

  return (
    <StatusMappingScreen
      key={project?.id ?? "tenant"}
      projects={scopeProjects}
      projectId={project?.id ?? null}
      tenantMappings={tenantMappings.data.data}
      mappings={projectMappings?.ok ? projectMappings.data.data : tenantMappings.data.data}
      statuses={statuses}
      jira={availability}
      canManageIntegrations={can(me.permissions, "integrations.manage")}
    />
  );
}
