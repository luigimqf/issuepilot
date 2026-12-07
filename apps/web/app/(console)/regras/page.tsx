import type { PageMeta, Project, Repository, Rule } from "@issue-pilot/contracts";
import { can } from "@issue-pilot/domain";
import { redirect } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { isDefaultFilter, PAGE_SIZE, parseFilters, rulesApiQuery, rulesHref } from "./rule-options";
import { RulesScreen } from "./rules-screen";

export const metadata = { title: "Regras — issue-pilot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
type RuleList = { data: Rule[]; meta: PageMeta };

const PROJECT_PAGE_SIZE = 100;

/** Projetos que o usuário enxerga, com os arquivados (a regra de um projeto arquivado segue editável). */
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

async function rulesTotal(query: string): Promise<number> {
  const listed = await apiFetch<RuleList>(`/rules?${query}`);
  if (!listed.ok) throw new Error("Não foi possível carregar as regras.");
  return listed.data.meta.total;
}

/**
 * Tela Regras (RF-009; mockup design/telas/regras.html). A aba, os filtros e a página vêm da query:
 * `?aba=sugeridas`, `?severidade=`, `?categoria=`, `?status=`, `?pagina=`.
 */
export default async function RulesPage({ searchParams }: { searchParams: SearchParams }) {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { permissions } = result.me;
  const filters = parseFilters(await searchParams);

  // Os projetos só servem a quem gerencia regras em algum escopo (formulário e ações por regra).
  const managesAnywhere = permissions.some((p) => p.permission === "rules.manage");
  const [listed, projects] = await Promise.all([
    apiFetch<RuleList>(`/rules?${rulesApiQuery(filters)}`),
    managesAnywhere ? visibleProjects() : Promise.resolve<Project[]>([]),
  ]);
  if (!listed.ok) throw new Error("Não foi possível carregar as regras.");
  const { data: rules, meta } = listed.data;
  // Página além da última (a regra que restava nela foi arquivada ou decidida): volta para a última.
  if (rules.length === 0 && meta.total > 0) {
    redirect(rulesHref({ ...filters, page: Math.ceil(meta.total / PAGE_SIZE) }));
  }

  const suggestedCount =
    filters.tab === "sugeridas" ? meta.total : await rulesTotal("status=suggested&pageSize=1");
  // "Nenhuma regra cadastrada" só quando não há regra em status nenhum (as sugeridas ficam na outra aba).
  const noRules =
    filters.tab === "regras" &&
    rules.length === 0 &&
    isDefaultFilter(filters) &&
    (await rulesTotal("pageSize=1")) - suggestedCount === 0;

  const canManageTenant = can(permissions, "rules.manage");
  const managedProjects = projects.filter((p) => can(permissions, "rules.manage", p.id));
  // Regra de repositório: quem gerencia só alguns projetos precisa saber de qual projeto é o repositório.
  const managedRepositoryIds = new Set<string>();
  if (!canManageTenant && rules.some((rule) => rule.scopeType === "repository")) {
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
  const canManage = (rule: Rule) =>
    canManageTenant ||
    (rule.scopeType === "project" && managedProjectIds.has(rule.scopeId ?? "")) ||
    (rule.scopeType === "repository" && managedRepositoryIds.has(rule.scopeId ?? ""));

  return (
    <RulesScreen
      filters={filters}
      rules={rules}
      total={meta.total}
      suggestedCount={suggestedCount}
      noRules={noRules}
      manageableRuleIds={rules.filter(canManage).map((rule) => rule.id)}
      canManageTenant={canManageTenant}
      managedProjectNames={managedProjects.map((p) => p.name)}
      // Regra nova só em projeto ativo (como nas outras telas); as de projeto arquivado seguem editáveis.
      projects={managedProjects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name }))}
    />
  );
}
