// Carga da tela Saúde da configuração: os projetos do seletor e o relatório do escopo escolhido. Sem
// "use client" e sem `server-only`: a página passa o `apiFetch`, e os testes, uma API simulada.
import type { HealthCheck, HealthReport, Project } from "@issue-pilot/contracts";
import { can, type EffectivePermission } from "@issue-pilot/domain";
import type { ApiResult } from "@/lib/api";
import { parseProject } from "./health-options";

export type HealthFetcher = <T>(path: string) => Promise<ApiResult<T>>;

export interface LoadedHealth {
  projects: Array<{ id: string; name: string }>;
  /** Projeto escolhido; nulo = só a empresa. */
  projectId: string | null;
  /** Nulo quando alguma chamada falhou: a tela mostra o erro com "Tente de novo". */
  checks: HealthCheck[] | null;
}

const PROJECT_PAGE_SIZE = 100;

/** Projetos ativos que o usuário enxerga (a lista da API já vem filtrada pelo acesso); nulo se falhar. */
async function visibleProjects(fetcher: HealthFetcher): Promise<Project[] | null> {
  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const listed = await fetcher<{ data: Project[]; meta: { total: number } }>(
      `/projects?pageSize=${PROJECT_PAGE_SIZE}&page=${page}`,
    );
    if (!listed.ok) return null;
    projects.push(...listed.data.data);
    if (projects.length >= listed.data.meta.total || listed.data.data.length === 0) break;
  }
  return projects;
}

export async function loadHealth(
  fetcher: HealthFetcher,
  permissions: readonly EffectivePermission[],
  params: Record<string, string | string[] | undefined>,
): Promise<LoadedHealth> {
  const visible = await visibleProjects(fetcher);
  // Sem a lista não dá para saber se o projeto da query é um dos que a pessoa pode ver.
  if (visible === null) return { projects: [], projectId: null, checks: null };
  const projects = visible
    .filter((project) => can(permissions, "config_health.read", project.id))
    .map(({ id, name }) => ({ id, name }));
  const projectId = parseProject(params, projects);
  const report = await fetcher<HealthReport>(
    projectId ? `/config-health?projectId=${projectId}` : "/config-health",
  );
  return { projects, projectId, checks: report.ok ? report.data.checks : null };
}
