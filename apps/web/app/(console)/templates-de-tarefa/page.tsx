import type { IssueTemplate, Project } from "@issue-pilot/contracts";
import { can } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { TemplatesScreen } from "./templates-screen";

export const metadata = { title: "Templates de tarefa — issue-pilot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PAGE_SIZE = 100;

/** Projetos ativos que o usuário enxerga (a API filtra pelo acesso). Arquivados ficam fora do seletor. */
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
 * Tela Templates de tarefa (RF-008; mockup design/telas/templates-de-tarefa.html): o padrão da empresa ou,
 * com `?projeto=<id>`, os templates efetivos de um projeto ativo (o próprio ou o herdado, por tipo).
 */
export default async function TemplatesPage({ searchParams }: { searchParams: SearchParams }) {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { me } = result;

  const projects = await activeProjects();
  const requested = (await searchParams).projeto;
  const project = projects.find((p) => p.id === requested) ?? null;

  const templates = await apiFetch<{ data: IssueTemplate[] }>(
    `/issue-templates${project ? `?projectId=${project.id}` : ""}`,
  );
  if (!templates.ok) throw new Error("Não foi possível carregar os templates.");

  return (
    <TemplatesScreen
      // Trocar de escopo recria a tela (diálogos e erros não vazam de um escopo para o outro).
      key={project?.id ?? "tenant"}
      templates={templates.data.data}
      projects={projects.map((p) => ({ id: p.id, name: p.name }))}
      scope={project ? { id: project.id, name: project.name } : null}
      canManageScope={can(me.permissions, "issue_templates.manage", project?.id)}
      // Quem só gerencia templates de projetos vê o padrão da empresa para consulta.
      managesSomeProject={projects.some((p) => can(me.permissions, "issue_templates.manage", p.id))}
    />
  );
}
