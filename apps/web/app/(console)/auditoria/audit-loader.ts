// Carga da tela Auditoria: os projetos do filtro, a página de eventos e o detalhe aberto. Sem "use client" e
// sem `server-only`: a página passa o `apiFetch`, e os testes, uma API simulada.
import type {
  AuditActor,
  AuditActorList,
  AuditEventDetail,
  AuditEventList,
  DomainEvent,
  Project,
} from "@issue-pilot/contracts";
import { can, type EffectivePermission } from "@issue-pilot/domain";
import type { ApiResult } from "@/lib/api";
import { eventsApiQuery, parseFilters, type AuditFilters } from "./audit-options";

export type AuditFetcher = <T>(path: string) => Promise<ApiResult<T>>;

export interface LoadedAudit {
  filters: AuditFilters;
  /** Projetos em que a pessoa lê a auditoria (com os arquivados: os eventos deles continuam na trilha). */
  projects: Array<{ id: string; name: string }>;
  /** Pessoas do filtro "Pessoa ou agente": quem aparece na trilha que a pessoa enxerga. */
  people: AuditActor[];
  /** Nulo quando a lista, as pessoas ou os projetos falharam: a tela mostra o erro com "Tente de novo". */
  list: { events: DomainEvent[]; total: number } | null;
  detail: AuditEventDetail | null;
  /** O detalhe pedido não pôde ser lido (a lista continua na tela). */
  detailFailed: boolean;
}

const PROJECT_PAGE_SIZE = 100;

async function visibleProjects(fetcher: AuditFetcher): Promise<Project[] | null> {
  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const listed = await fetcher<{ data: Project[]; meta: { total: number } }>(
      `/projects?includeArchived=true&pageSize=${PROJECT_PAGE_SIZE}&page=${page}`,
    );
    if (!listed.ok) return null;
    projects.push(...listed.data.data);
    if (projects.length >= listed.data.meta.total || listed.data.data.length === 0) break;
  }
  return projects;
}

export async function loadAudit(
  fetcher: AuditFetcher,
  permissions: readonly EffectivePermission[],
  params: Record<string, string | string[] | undefined>,
): Promise<LoadedAudit> {
  const parsed = parseFilters(params);
  const visible = await visibleProjects(fetcher);
  if (visible === null) {
    return {
      filters: parsed,
      projects: [],
      people: [],
      list: null,
      detail: null,
      detailFailed: false,
    };
  }
  const projects = visible
    .filter((project) => can(permissions, "audit.read", project.id))
    .map(({ id, name }) => ({ id, name }));
  // Projeto da query que a pessoa não lê: o filtro sai (a API responderia 404).
  const projectId = projects.some((p) => p.id === parsed.projectId) ? parsed.projectId : null;
  let filters: AuditFilters = { ...parsed, projectId };

  const [listed, actors, detailed] = await Promise.all([
    fetcher<AuditEventList>(`/audit-events?${eventsApiQuery(filters)}`),
    fetcher<AuditActorList>("/audit-events/actors"),
    filters.eventId ? fetcher<AuditEventDetail>(`/audit-events/${filters.eventId}`) : null,
  ]);
  // Evento que não existe ou fora do escopo: o painel não abre.
  if (detailed && !detailed.ok && detailed.status === 404) filters = { ...filters, eventId: null };
  return {
    filters,
    projects,
    people: actors.ok ? actors.data.data : [],
    list:
      listed.ok && actors.ok ? { events: listed.data.data, total: listed.data.meta.total } : null,
    detail: detailed?.ok ? detailed.data : null,
    detailFailed: detailed !== null && !detailed.ok && detailed.status !== 404,
  };
}
