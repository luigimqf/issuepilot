// Opções e textos da tela Regras usados pela página (servidor) e pela tela (cliente). Sem "use client":
// constantes exportadas de um módulo de cliente chegam ao servidor como referência, não como valor.
import {
  RULE_CATEGORIES,
  RULE_SEVERITIES,
  type Rule,
  type RuleCategory,
  type RuleSeverity,
  type RuleStatus,
} from "@issue-pilot/contracts";

export const PAGE_SIZE = 20;

/** Filtro de status da aba Regras; `status` nulo = todos os status. */
export const STATUS_FILTERS = [
  { value: "ativas", label: "Ativas", status: "active" },
  { value: "arquivadas", label: "Arquivadas", status: "archived" },
  { value: "recusadas", label: "Recusadas", status: "rejected" },
  { value: "todos", label: "Todos", status: null },
] as const satisfies ReadonlyArray<{ value: string; label: string; status: RuleStatus | null }>;
export type StatusFilter = (typeof STATUS_FILTERS)[number]["value"];

export type RulesTab = "regras" | "sugeridas";

export interface RuleFilters {
  tab: RulesTab;
  severity: RuleSeverity | null;
  category: RuleCategory | null;
  status: StatusFilter;
  page: number;
}

export const DEFAULT_FILTERS: RuleFilters = {
  tab: "regras",
  severity: null,
  category: null,
  status: "ativas",
  page: 1,
};

type SearchParams = Record<string, string | string[] | undefined>;

const oneOf = <T extends string>(options: readonly T[], value: unknown): T | null =>
  options.find((option) => option === value) ?? null;

/** Lê `?aba=&severidade=&categoria=&status=&pagina=`; valor desconhecido cai no padrão. */
export function parseFilters(params: SearchParams): RuleFilters {
  const page = Number(params.pagina);
  return {
    tab: params.aba === "sugeridas" ? "sugeridas" : "regras",
    severity: oneOf(RULE_SEVERITIES, params.severidade),
    category: oneOf(RULE_CATEGORIES, params.categoria),
    status:
      oneOf(
        STATUS_FILTERS.map((filter) => filter.value),
        params.status,
      ) ?? DEFAULT_FILTERS.status,
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/** Endereço da tela com os filtros (só os que saem do padrão entram na query). */
export function rulesHref(filters: RuleFilters): string {
  const query = new URLSearchParams();
  if (filters.tab === "sugeridas") query.set("aba", "sugeridas");
  if (filters.severity) query.set("severidade", filters.severity);
  if (filters.category) query.set("categoria", filters.category);
  if (filters.status !== DEFAULT_FILTERS.status) query.set("status", filters.status);
  if (filters.page > 1) query.set("pagina", String(filters.page));
  const text = query.toString();
  return text ? `/regras?${text}` : "/regras";
}

/** Os filtros da aba Regras estão no padrão (só as ativas, sem severidade nem categoria)? */
export const isDefaultFilter = (filters: RuleFilters) =>
  !filters.severity && !filters.category && filters.status === DEFAULT_FILTERS.status;

/** Query de `GET /rules` para a aba e os filtros pedidos. */
export function rulesApiQuery(filters: RuleFilters): string {
  const query = new URLSearchParams({ page: String(filters.page), pageSize: String(PAGE_SIZE) });
  if (filters.tab === "sugeridas") {
    query.set("status", "suggested");
    return query.toString();
  }
  const status = STATUS_FILTERS.find((filter) => filter.value === filters.status)!.status;
  if (status) query.set("status", status);
  if (filters.severity) query.set("severity", filters.severity);
  if (filters.category) query.set("category", filters.category);
  return query.toString();
}

/** Escopo por extenso. Repositório sem nome = desvinculado do projeto (a regra foi arquivada). */
export function scopeLabel(rule: Pick<Rule, "scopeType" | "scopeName">): string {
  if (rule.scopeType === "tenant") return "Toda a empresa";
  if (rule.scopeType === "project") return rule.scopeName ? `Projeto ${rule.scopeName}` : "Projeto";
  return rule.scopeName ? `Repositório ${rule.scopeName}` : "Repositório desvinculado";
}

// Textos do mockup aprovado (design/telas/regras.html), fora da tabela "Textos da interface" da spec.
export const RULE_TEXTS = {
  help: "Restrições da empresa que valem em toda entrega. Cada edição cria uma versão nova; specs e auditoria citam a versão usada.",
  readOnly: "Você pode ver as regras, mas só Tech Lead e Admin podem criar, editar ou aprovar.",
  suggestedHelp:
    "Regras propostas pela IA a partir dos documentos da Base de conhecimento. Só valem depois de aprovadas por Tech Lead ou Admin.",
  /** Documento de origem (feature 006). Sem ele (dado antigo), o texto genérico. */
  suggestedSource: (source: Rule["sourceDocument"]) =>
    source
      ? `Sugerida a partir de ${source.title} · versão ${source.version}.`
      : "Sugerida a partir de um documento da Base de conhecimento.",
  unlinkedArchived: "Arquivada quando o repositório foi desvinculado do projeto.",
  descriptionHelp:
    "Diga o que é exigido ou proibido e em que situação. É este texto que a IA compara com a spec e com o feedback.",
  archive:
    "Ela deixa de valer em novas specs, feedbacks e merges. As versões continuam no histórico e nas specs que já a citam. Não é possível desarquivar.",
  reject:
    "Ela não vai valer em nenhuma spec e não poderá ser aprovada depois. Se precisar dela, crie uma regra nova.",
  historyAuthors:
    'Versão criada pela IA aparece com o autor "Sugerida pela IA"; a do comando de exemplo, com "Sistema".',
  updated: (version: number) => `Regra atualizada. Agora na versão ${version}.`,
  unchanged: "Nenhuma alteração para salvar.",
  /** Filtro padrão (Ativas) sem resultado, com regras em outros status (aprovado em 2026-12-07). */
  noActive: "Nenhuma regra ativa.",
  approved: "Regra aprovada.",
  rejected: "Regra recusada.",
  archived: "Regra arquivada.",
} as const;

/** Aviso de quem gerencia regras só de alguns projetos. */
export function restrictedNotice(projectNames: readonly string[]): string {
  const names = new Intl.ListFormat("pt-BR", { type: "conjunction" }).format(projectNames);
  const scope =
    projectNames.length === 1
      ? `do projeto ${names} e dos repositórios dele`
      : `dos projetos ${names} e dos repositórios deles`;
  return `Você gerencia as regras ${scope}. As regras da empresa aparecem só para leitura.`;
}
