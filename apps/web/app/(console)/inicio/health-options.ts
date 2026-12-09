// Textos e agrupamento da tela Saúde da configuração usados pela página (servidor) e pela tela (cliente).
// Sem "use client": constantes exportadas de um módulo de cliente chegam ao servidor como referência.
import {
  HEALTH_GROUPS,
  type HealthCheck,
  type HealthGroup,
  type HealthStatus,
} from "@issue-pilot/contracts";

/** Opção do seletor que mostra só as checagens da empresa (sem `?projeto=`). */
export const TENANT_SCOPE = "Só a empresa";

export const HEALTH_TEXTS = {
  title: "Saúde da configuração",
  lead: "O que falta para a pipeline rodar neste projeto. Resolva primeiro os itens bloqueantes.",
  selector: "Projeto",
  blockingTag: "Bloqueante",
  resolve: "Resolver",
  noRepositories:
    "Este projeto ainda não tem repositório vinculado. Vincule um repositório em Projetos para ver o CLAUDE.md e o perfil dele aqui.",
  loadError: "Não foi possível carregar a saúde da configuração. Tente de novo.",
} as const;

type SearchParams = Record<string, string | string[] | undefined>;

/** Lê `?projeto=<id>`; id que não está entre os projetos que a pessoa pode ver cai na empresa. */
export function parseProject(
  params: SearchParams,
  projects: ReadonlyArray<{ id: string }>,
): string | null {
  const value = params.projeto;
  return typeof value === "string" && projects.some((p) => p.id === value) ? value : null;
}

export const healthHref = (projectId: string | null): string =>
  projectId ? `/?projeto=${projectId}` : "/";

const isBlockingPending = (check: HealthCheck) => check.blocking && check.status !== "ok";

const SEVERITY: Record<HealthStatus, number> = { ok: 0, warning: 1, missing: 2 };

export interface HealthGroupView {
  group: HealthGroup;
  /** Pior status entre os itens do grupo. */
  status: HealthStatus;
  checks: HealthCheck[];
}

/**
 * Itens por grupo, na ordem em que o serviço os devolve. Grupos com pendência bloqueante vêm primeiro; os
 * demais ficam na ordem do catálogo.
 */
export function groupChecks(checks: readonly HealthCheck[]): HealthGroupView[] {
  const views = HEALTH_GROUPS.flatMap((group): HealthGroupView[] => {
    const own = checks.filter((check) => check.group === group);
    if (own.length === 0) return [];
    const status = own.reduce<HealthStatus>(
      (worst, check) => (SEVERITY[check.status] > SEVERITY[worst] ? check.status : worst),
      "ok",
    );
    return [{ group, status, checks: own }];
  });
  const blocked = (view: HealthGroupView) => view.checks.some(isBlockingPending);
  return [...views.filter(blocked), ...views.filter((view) => !blocked(view))];
}

export interface HealthSummary {
  tone: HealthStatus;
  text: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Resumo no topo da tela: bloqueantes e avisos, com os textos da spec. */
export function summarize(checks: readonly HealthCheck[], projectId: string | null): HealthSummary {
  const blocking = checks.filter(isBlockingPending).length;
  const warnings = checks.filter((c) => c.status !== "ok" && !isBlockingPending(c)).length;
  const warningsText = plural(warnings, "aviso", "avisos");
  if (blocking > 0) {
    const count = plural(blocking, "pendência bloqueante", "pendências bloqueantes");
    // Texto da spec, também com zero avisos ("e 0 avisos").
    const head = `Há ${count} e ${warningsText}.`;
    const tail = projectId
      ? "Enquanto houver pendência bloqueante, a pipeline não roda neste projeto."
      : "Escolha um projeto para ver também o CLAUDE.md e o perfil dos repositórios dele.";
    return { tone: "missing", text: `${head} ${tail}` };
  }
  if (warnings > 0) {
    return {
      tone: "warning",
      text: `Nenhuma pendência bloqueante. Há ${warningsText} para revisar.`,
    };
  }
  return {
    tone: "ok",
    text: projectId
      ? "Tudo certo com a configuração deste projeto."
      : "Tudo certo com a configuração da empresa. Escolha um projeto para ver também o CLAUDE.md e o perfil dos repositórios dele.",
  };
}

/** O console e o endereço de "Resolver" ficam no mesmo host: o link usa só o caminho e a query. */
export function resolveHref(resolveUrl: string | null | undefined): string | null {
  if (!resolveUrl) return null;
  try {
    const url = new URL(resolveUrl);
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}
