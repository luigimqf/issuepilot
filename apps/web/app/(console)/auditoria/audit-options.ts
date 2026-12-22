// Opções e textos da tela Auditoria (feature 015, RF-025) usados pela página (servidor) e pela tela (cliente).
// Sem "use client": constantes exportadas de um módulo de cliente chegam ao servidor como referência.
import {
  AGENT_NAMES,
  AUDIT_EVENT_LABELS,
  AUDIT_EVENT_TYPES,
  AUDIT_MESSAGES,
  AUDIT_PAYLOAD_PERSON_KEYS,
  type AuditActor,
  type AuditCitedRule,
  type AuditEventType,
  type AuditPerson,
  type DomainEvent,
} from "@issue-pilot/contracts";

export const PAGE_SIZE = 20;

/** Espera depois da digitação antes de refazer a lista do filtro "Tipo de evento". */
export const TYPE_SEARCH_DEBOUNCE_MS = 150;

export const AUDIT_ORDERS = ["asc", "desc"] as const;
/** `asc`: do mais antigo para o mais novo. */
export type AuditOrder = (typeof AUDIT_ORDERS)[number];

export interface AuditFilters {
  issueKey: string | null;
  projectId: string | null;
  /** Id de um usuário ou nome de um agente. */
  actor: string | null;
  eventType: AuditEventType | null;
  /** Dias de São Paulo, `AAAA-MM-DD`. */
  from: string | null;
  to: string | null;
  /** Ordem escolhida; nulo é a padrão (mais novo primeiro; com tarefa, mais antigo primeiro). */
  order: AuditOrder | null;
  page: number;
  /** Evento com o detalhe aberto. */
  eventId: string | null;
}

export const DEFAULT_FILTERS: AuditFilters = {
  issueKey: null,
  projectId: null,
  actor: null,
  eventType: null,
  from: null,
  to: null,
  order: null,
  page: 1,
  eventId: null,
};

type SearchParams = Record<string, string | string[] | undefined>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT_ID = /^[1-9][0-9]{0,18}$/;
const ISSUE_KEY_MAX = 100;
/** Página pedida no endereço além disto vale como esta: a tela volta para a última que existe. */
export const MAX_PAGE = 1_000_000;

const oneOf = <T extends string>(options: readonly T[], value: unknown): T | null =>
  options.find((option) => option === value) ?? null;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** `AAAA-MM-DD` de um dia que existe. */
function day(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

/** Lê `?tarefa=&projeto=&ator=&tipo=&de=&ate=&ordem=&pagina=&evento=`; valor desconhecido cai no padrão. */
export function parseFilters(params: SearchParams): AuditFilters {
  // As chaves do tracker são em maiúsculas: "pag-42" acha "PAG-42".
  const issueKey = text(params.tarefa)?.toUpperCase() ?? null;
  const project = text(params.projeto);
  const actor = text(params.ator);
  const page = Number(params.pagina);
  const eventId = text(params.evento);
  const days = [day(params.de), day(params.ate)];
  // Período invertido: lê na ordem certa (a API recusaria o início depois do fim).
  const [from, to] =
    days[0] && days[1] && days[0] > days[1] ? [days[1], days[0]] : [days[0]!, days[1]!];
  return {
    issueKey: issueKey && issueKey.length <= ISSUE_KEY_MAX ? issueKey : null,
    projectId: project && UUID.test(project) ? project : null,
    actor: actor && (UUID.test(actor) || oneOf(AGENT_NAMES, actor)) ? actor : null,
    eventType: oneOf(AUDIT_EVENT_TYPES, params.tipo),
    from,
    to,
    order: oneOf(AUDIT_ORDERS, params.ordem),
    page: Number.isInteger(page) && page > 0 ? Math.min(page, MAX_PAGE) : 1,
    eventId: eventId && EVENT_ID.test(eventId) ? eventId : null,
  };
}

/** Endereço da tela com os filtros (só os que saem do padrão entram na query). */
export function auditHref(filters: AuditFilters): string {
  const query = new URLSearchParams();
  if (filters.issueKey) query.set("tarefa", filters.issueKey);
  if (filters.projectId) query.set("projeto", filters.projectId);
  if (filters.actor) query.set("ator", filters.actor);
  if (filters.eventType) query.set("tipo", filters.eventType);
  if (filters.from) query.set("de", filters.from);
  if (filters.to) query.set("ate", filters.to);
  if (filters.order) query.set("ordem", filters.order);
  if (filters.page > 1) query.set("pagina", String(filters.page));
  if (filters.eventId) query.set("evento", filters.eventId);
  const search = query.toString();
  return search ? `/auditoria?${search}` : "/auditoria";
}

export const isDefaultFilter = (filters: AuditFilters) =>
  !filters.issueKey &&
  !filters.projectId &&
  !filters.actor &&
  !filters.eventType &&
  !filters.from &&
  !filters.to;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Começo do dia em São Paulo, em UTC. O Brasil não tem horário de verão desde 2019: sempre UTC-3. */
const saoPauloDayStart = (value: string, plusDays = 0) =>
  new Date(new Date(`${value}T00:00:00-03:00`).getTime() + plusDays * DAY_MS).toISOString();

/** Query de `GET /audit-events` para os filtros pedidos. */
export function eventsApiQuery(filters: AuditFilters): string {
  const query = new URLSearchParams({ page: String(filters.page), pageSize: String(PAGE_SIZE) });
  if (filters.issueKey) query.set("issueKey", filters.issueKey);
  if (filters.projectId) query.set("projectId", filters.projectId);
  if (filters.actor) query.set("actorId", filters.actor);
  if (filters.eventType) query.set("eventType", filters.eventType);
  if (filters.from) query.set("from", saoPauloDayStart(filters.from));
  // O fim é exclusivo na API: "até o dia 20" manda o começo do dia 21.
  if (filters.to) query.set("to", saoPauloDayStart(filters.to, 1));
  if (filters.order) query.set("order", filters.order);
  return query.toString();
}

export interface Option<T extends string = string> {
  value: T;
  label: string;
}

/** Os tipos do catálogo, pelo rótulo, em ordem alfabética. */
export const EVENT_TYPE_OPTIONS: ReadonlyArray<Option<AuditEventType>> = AUDIT_EVENT_TYPES.map(
  (value) => ({ value, label: AUDIT_EVENT_LABELS[value] }),
).sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));

/** Sem maiúsculas nem acentos, para comparar o que foi digitado com os rótulos. */
export const searchKey = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

/** As opções cujo rótulo contém o texto digitado; sem texto, todas. */
export function filterOptions<T extends string>(
  options: ReadonlyArray<Option<T>>,
  typed: string,
): Array<Option<T>> {
  const key = searchKey(typed);
  return key === "" ? [...options] : options.filter((o) => searchKey(o.label).includes(key));
}

export const AGENT_OPTIONS: readonly string[] = AGENT_NAMES;

export const eventCount = (total: number) => (total === 1 ? "1 evento" : `${total} eventos`);

type Ordered = Pick<AuditFilters, "issueKey" | "order">;

/** A ordem padrão (a mesma da API): a linha do tempo de uma tarefa se lê do começo. */
const defaultOrder = (filters: Ordered): AuditOrder => (filters.issueKey ? "asc" : "desc");

export const effectiveOrder = (filters: Ordered): AuditOrder =>
  filters.order ?? defaultOrder(filters);

const ORDER_SENTENCES = {
  asc: "do mais antigo para o mais novo",
  desc: "do mais novo para o mais antigo",
} as const;

export function orderText(filters: Ordered): string {
  const sentence = ORDER_SENTENCES[effectiveOrder(filters)];
  return filters.issueKey
    ? `Linha do tempo de ${filters.issueKey}: ${sentence}`
    : sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** Controle "Ordem": o texto da ordem em uso e o endereço da contrária, na primeira página. */
export function orderToggle(filters: AuditFilters): { label: string; href: string } {
  const current = effectiveOrder(filters);
  const next: AuditOrder = current === "asc" ? "desc" : "asc";
  return {
    label: AUDIT_TEXTS.order[current],
    // A ordem padrão não vai no endereço.
    href: auditHref({
      ...filters,
      order: next === defaultOrder(filters) ? null : next,
      page: 1,
      eventId: null,
    }),
  };
}

/**
 * A opção marcada quando a lista do filtro "Tipo de evento" abre: a do tipo escolhido (ou "Todos", sem
 * escolha). Enter logo depois de abrir mantém o que estava escolhido.
 */
export const selectedOptionIndex = (options: ReadonlyArray<Option>, selected: string | null) =>
  Math.max(
    options.findIndex((option) => option.value === (selected ?? "")),
    0,
  );

/** Título com a versão; sem versão conhecida, só o título. */
export const versionedTitle = (title: string | null, version: number | null) => {
  const name = title ?? AUDIT_MESSAGES.noValue;
  return version === null ? name : `${name} (v${version})`;
};

/** Nome da pessoa no filtro; a desativada continua na lista, marcada. */
export const personLabel = (person: Pick<AuditActor, "name" | "active">) =>
  person.active ? person.name : `${person.name} (desativado)`;

export const totalPages = (total: number) => Math.max(1, Math.ceil(total / PAGE_SIZE));

export const pageText = (page: number, total: number) => `Página ${page} de ${totalPages(total)}`;

/** "Regra citada" da linha: a primeira regra com a versão e quantas mais o evento cita. */
export function citedRuleText(
  rules: readonly AuditCitedRule[],
): { first: string; more: number } | null {
  const first = rules[0];
  return first ? { first: `${first.title} (v${first.version})`, more: rules.length - 1 } : null;
}

/** Os estados de um "Estado alterado", com os códigos da pipeline (como no CLI). */
export function stateChangeText(event: Pick<DomainEvent, "fromState" | "toState">): string | null {
  if (event.fromState && event.toState) return `${event.fromState} → ${event.toState}`;
  return event.toState ?? event.fromState ?? null;
}

// Textos do mockup aprovado (design/telas/auditoria.html, 2026-12-21), na tabela "Textos da tela" da spec 015
// (um teste confere). Título, filtros, colunas, vazio e atores vêm de AUDIT_MESSAGES.
export const AUDIT_TEXTS = {
  help: "Página de eventos registrados na plataforma.",
  filters: "Filtros",
  all: "Todos",
  people: "Pessoas",
  agents: "Agentes",
  noType: "Nenhum tipo encontrado.",
  from: "De",
  to: "Até",
  order: {
    label: "Ordem",
    desc: "Novo - antigo",
    asc: "Antigo - novo",
    toggle: "Inverter a ordem",
  },
  filter: "Filtrar",
  clear: "Limpar filtros",
  details: "Detalhes",
  open: "Ver detalhes",
  /** Nome do link da linha para leitores de tela. */
  openEvent: (event: string, when: string) => `Ver detalhes de ${event}, ${when}`,
  filterByIssue: (issueKey: string) => `Filtrar por ${issueKey}`,
  pagination: "Paginação",
  previous: "Anterior",
  next: "Próxima",
  detail: {
    title: "Detalhe do evento",
    close: "Fechar",
    openIssue: "Abrir no Jira",
    openReview: "Abrir no GitHub",
    event: {
      event: "Evento",
      occurredAt: "Data e hora",
      actor: "Ator",
      issue: "Tarefa",
      project: "Projeto",
      specVersion: "Versão da spec",
      state: "Estado",
    },
    feedbackTitle: "Feedback",
    feedback: { body: "Texto", checkpoint: "Checkpoint", outcome: "Resultado", review: "Revisão" },
    conflictsTitle: "Conflitos",
    overrideTitle: "Override",
    override: {
      status: "Situação",
      conflict: "Conflito",
      requestedBy: "Pedido por",
      justification: "Justificativa",
      decidedBy: "Decidido por",
      note: "Nota da decisão",
    },
    scopeChangeTitle: "Mudança de escopo",
    scopeChange: {
      status: "Situação",
      criteria: "Critérios de aceite afetados",
      decidedBy: "Decidido por",
      note: "Nota da decisão",
    },
    gateTitle: "Gate",
    gate: {
      agent: "Gate",
      result: "Resultado",
      round: "Ciclo e iteração",
      commit: "Commit",
      summary: "Resumo",
      findings: "Achados",
    },
    cycleAndIteration: (cycle: number, iteration: number) =>
      `ciclo ${cycle}, iteração ${iteration}`,
    decidedAt: (name: string, when: string) => `${name}, em ${when}`,
    rulesTitle: "Regras citadas",
    ruleText: "Texto desta versão:",
    payloadTitle: "Dados do evento",
    loadFailed: "Não foi possível carregar o evento. Tente de novo.",
  },
} as const;

export const CHECKPOINT_LABELS = {
  plan: "Plano (checkpoint 1)",
  implementation: "Implementação (checkpoint 2)",
  pull_request: "PR (checkpoint 3)",
} as const;

export const FEEDBACK_OUTCOME_LABELS = {
  accepted: "Aceito",
  rejected_conflict: "Recusado por conflito",
  scope_change: "Mudança de escopo",
  overridden: "Liberado por override",
} as const;

export const OVERRIDE_STATUS_LABELS = {
  requested: "Aguardando decisão",
  approved: "Aprovado",
  denied: "Negado",
} as const;

export const SCOPE_CHANGE_STATUS_LABELS = {
  pending: "Aguardando decisão",
  approved: "Aprovada",
  rejected: "Recusada",
  resolved_in_tracker: "Resolvida no Jira",
} as const;

export const GATE_RESULT_LABELS = {
  passed: "Passou",
  failed: "Falhou",
  error: "Erro",
} as const;

/** Nome em português dos campos conhecidos do payload (tabela da spec 015). */
export const PAYLOAD_FIELD_LABELS: Readonly<Record<string, string>> = {
  trigger: "Gatilho",
  reason: "Motivo",
  checkpoint: "Checkpoint",
  outcome: "Resultado",
  result: "Resultado",
  decision: "Decisão",
  status: "Situação",
  agent: "Gate",
  cycle: "Ciclo",
  iteration: "Iteração",
  limit: "Limite de iterações",
  commitSha: "Commit",
  number: "Número do PR",
  reviewerLogin: "Revisor",
  reviewUrl: "Link da revisão",
  state: "Estado",
  version: "Versão",
  roleKey: "Papel",
  provider: "Fornecedor",
  justification: "Justificativa",
  warningJustification: "Justificativa",
  affectedAcceptanceCriteria: "Critérios de aceite afetados",
  fullName: "Repositório",
  missingFields: "Campos faltando",
  code: "Tarefa do plano",
  error: "Erro",
  labels: "Labels",
  changes: "Campos alterados",
  changed: "Campos alterados",
  changedFields: "Campos alterados",
  scope: "Escopo",
  scopeType: "Escopo",
  severity: "Severidade",
  category: "Categoria",
  issueType: "Tipo de tarefa",
  docType: "Tipo de documento",
  userId: "Pessoa",
  requestedBy: "Pedido por",
  decidedBy: "Decidido por",
  approverId: "Aprovado por",
};

export interface PayloadEntry {
  name: string;
  /** Campo sem nome em português: aparece com o nome técnico, em fonte de código. */
  technical: boolean;
  value: string;
}

const isPrimitive = (value: unknown): value is string | number | boolean =>
  ["string", "number", "boolean"].includes(typeof value);

function payloadValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return AUDIT_MESSAGES.noValue;
  if (isPrimitive(value)) return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return AUDIT_MESSAGES.noValue;
    return value.every(isPrimitive) ? value.join(", ") : JSON.stringify(value);
  }
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([, item]) => isPrimitive(item))
    ? entries.map(([key, item]) => `${key}: ${String(item)}`).join(" · ")
    : JSON.stringify(value);
}

/** O payload em pares nome/valor, na ordem gravada. O id de uma pessoa de `people` vira o nome dela. */
export function payloadEntries(
  payload: Record<string, unknown>,
  people: readonly AuditPerson[],
): PayloadEntry[] {
  const names = new Map(people.map((person) => [person.id, person.name]));
  return Object.entries(payload).map(([key, value]) => {
    const label = PAYLOAD_FIELD_LABELS[key];
    const person =
      (AUDIT_PAYLOAD_PERSON_KEYS as readonly string[]).includes(key) && typeof value === "string"
        ? names.get(value)
        : undefined;
    return {
      name: label ?? key,
      technical: label === undefined,
      value: person ?? payloadValue(value),
    };
  });
}
