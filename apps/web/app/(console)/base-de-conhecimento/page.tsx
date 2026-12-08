import type { KnowledgeDocument, PageMeta, Project, Repository } from "@issue-pilot/contracts";
import { can } from "@issue-pilot/domain";
import { redirect } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import {
  documentsApiQuery,
  isDefaultFilter,
  knowledgeHref,
  PAGE_SIZE,
  parseFilters,
} from "./knowledge-options";
import { KnowledgeScreen } from "./knowledge-screen";

export const metadata = { title: "Base de conhecimento — issue-pilot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
type DocumentList = { data: KnowledgeDocument[]; meta: PageMeta };

const PROJECT_PAGE_SIZE = 100;

/** Projetos que o usuário enxerga, com os arquivados (os documentos deles continuam na lista). */
async function visibleProjects(): Promise<Project[]> {
  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const listed = await apiFetch<{ data: Project[]; meta: { total: number } }>(
      `/projects?includeArchived=true&pageSize=${PROJECT_PAGE_SIZE}&page=${page}`,
    );
    if (!listed.ok) throw new Error("Não foi possível carregar os projetos.");
    projects.push(...listed.data.data);
    if (projects.length >= listed.data.meta.total || listed.data.data.length === 0) break;
  }
  return projects;
}

/**
 * Tela Base de conhecimento (RF-010; mockup design/telas/base-de-conhecimento.html). Os filtros e a página
 * vêm da query: `?status=`, `?tipo=`, `?escopo=` (`empresa` ou o id de um projeto), `?pagina=`.
 */
export default async function KnowledgePage({ searchParams }: { searchParams: SearchParams }) {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { permissions } = result.me;
  const filters = parseFilters(await searchParams);

  const [listed, projects] = await Promise.all([
    apiFetch<DocumentList>(`/knowledge/documents?${documentsApiQuery(filters)}`),
    visibleProjects(),
  ]);
  if (!listed.ok) throw new Error("Não foi possível carregar os documentos.");
  const { data: documents, meta } = listed.data;
  // Página além da última (o documento que restava nela foi arquivado): volta para a última.
  if (documents.length === 0 && meta.total > 0) {
    redirect(knowledgeHref({ ...filters, page: Math.ceil(meta.total / PAGE_SIZE) }));
  }

  const canManageTenant = can(permissions, "knowledge.upload");
  const managedProjects = projects.filter((p) => can(permissions, "knowledge.upload", p.id));
  // Documento de repositório: quem envia só em alguns projetos precisa saber de qual projeto é o repositório.
  const managedRepositoryIds = new Set<string>();
  if (!canManageTenant && documents.some((document) => document.scopeType === "repository")) {
    const lists = await Promise.all(
      managedProjects.map((p) =>
        apiFetch<{ data: Repository[] }>(`/projects/${p.id}/repositories`),
      ),
    );
    for (const list of lists) {
      if (!list.ok) throw new Error("Não foi possível carregar os repositórios.");
      for (const repository of list.data.data) managedRepositoryIds.add(repository.id);
    }
  }
  const managedProjectIds = new Set(managedProjects.map((p) => p.id));
  const canManage = (document: KnowledgeDocument) =>
    canManageTenant ||
    (document.scopeType === "project" && managedProjectIds.has(document.scopeId ?? "")) ||
    (document.scopeType === "repository" && managedRepositoryIds.has(document.scopeId ?? ""));

  return (
    <KnowledgeScreen
      filters={filters}
      documents={documents}
      total={meta.total}
      // "Nenhum documento ainda" só sem filtro: com filtro, o vazio é do filtro.
      noDocuments={meta.total === 0 && isDefaultFilter(filters)}
      manageableDocumentIds={documents.filter(canManage).map((document) => document.id)}
      canManageTenant={canManageTenant}
      managedProjectNames={managedProjects.map((p) => p.name)}
      // Documento novo só em projeto ativo (como nas outras telas).
      uploadProjects={managedProjects
        .filter((p) => !p.archived)
        .map((p) => ({ id: p.id, name: p.name }))}
      filterProjects={projects.map((p) => ({ id: p.id, name: p.name }))}
    />
  );
}
