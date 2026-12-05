import type { Project } from "@issue-pilot/contracts";
import { can } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { ProjectsScreen } from "./projects-screen";

export const metadata = { title: "Projetos e repositórios — issue-pilot" };

const PAGE_SIZE = 100;

/** Tela Projetos e repositórios (RF-004; mockup design/telas/projetos.html). A API filtra pelo acesso. */
export default async function ProjectsPage() {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { me } = result;

  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const listed = await apiFetch<{ data: Project[]; meta: { total: number } }>(
      `/projects?includeArchived=true&pageSize=${PAGE_SIZE}&page=${page}`,
    );
    if (!listed.ok) throw new Error("Não foi possível carregar os projetos.");
    projects.push(...listed.data.data);
    if (projects.length >= listed.data.meta.total || listed.data.data.length === 0) break;
  }

  return (
    <ProjectsScreen
      projects={projects}
      canCreate={can(me.permissions, "projects.manage")}
      manageableProjectIds={projects
        .filter((p) => can(me.permissions, "projects.manage", p.id))
        .map((p) => p.id)}
    />
  );
}
