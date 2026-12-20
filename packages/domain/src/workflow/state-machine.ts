// Máquina de estados da tarefa (specs/glossario.md › Estados e ciclos de vida; RF-014). Pura: sem I/O e sem
// fornecedor. Quem transiciona chama `decideTransition` e grava o estado e o `issue.transitioned` na mesma
// transação (`issuesRepo.applyTransition`). Transição fora da tabela é `INVALID_TRANSITION`.
import type { AgentName } from "../identity/cli-tokens.js";
import type { IssueState } from "../integrations/status-mapping.js";

/**
 * Quem pode fazer uma transição: o dev (Developer/Tech Lead), um agente do plugin, o sistema, um webhook ou
 * quem decide a mudança de escopo no console (`scope_approver`: PO, ou Tech Lead se o tenant permitir; o
 * service confere `scope_changes.approve`; feature 012).
 */
export type TransitionActorKind =
  "user" | `agent:${AgentName}` | "system" | "webhook" | "scope_approver";

export interface TransitionRule {
  from: IssueState;
  to: IssueState;
  actors: readonly TransitionActorKind[];
}

/**
 * Estados, além de `in_code_review`, em que a tarefa pode ter um PR aberto: depois do checkpoint 2 e na volta
 * das mudanças pedidas pelo revisor (inclusive escalada, ou em `needs_info` por mudança de escopo).
 */
export const MERGED_OUTSIDE_REVIEW_STATES: readonly IssueState[] = [
  "pr_draft",
  "implementing",
  "quality_check",
  "impl_review",
  "escalated",
  "needs_info",
];

/** As 31 transições do glossário, na ordem da tabela. */
export const TRANSITIONS: readonly TransitionRule[] = [
  // A DoR passa (sistema) ou a mudança de escopo é decidida no console (feature 012).
  { from: "needs_info", to: "ready", actors: ["system", "scope_approver"] },
  // Mudança de escopo recusada no console: a tarefa volta ao checkpoint de onde veio o feedback (2026-12-17).
  { from: "needs_info", to: "spec_review", actors: ["scope_approver"] },
  { from: "needs_info", to: "impl_review", actors: ["scope_approver"] },
  // Tarefa editada no tracker deixa de cumprir a Definition of Ready (feature 010).
  { from: "ready", to: "needs_info", actors: ["system"] },
  { from: "ready", to: "spec_generating", actors: ["user"] },
  // Spec salva (agente) ou timeout de 2 h voltando ao estado anterior (sistema).
  { from: "spec_generating", to: "spec_review", actors: ["agent:spec-writer", "system"] },
  { from: "spec_generating", to: "ready", actors: ["system"] },
  { from: "spec_generating", to: "escalated", actors: ["system"] },
  { from: "spec_review", to: "spec_generating", actors: ["user"] },
  { from: "spec_review", to: "spec_approved", actors: ["user"] },
  { from: "spec_review", to: "needs_info", actors: ["system"] },
  { from: "spec_approved", to: "implementing", actors: ["user"] },
  { from: "implementing", to: "quality_check", actors: ["agent:implementer"] },
  { from: "quality_check", to: "implementing", actors: ["system"] },
  { from: "quality_check", to: "impl_review", actors: ["system"] },
  { from: "quality_check", to: "escalated", actors: ["system"] },
  { from: "impl_review", to: "implementing", actors: ["user"] },
  { from: "impl_review", to: "pr_draft", actors: ["user"] },
  { from: "impl_review", to: "needs_info", actors: ["system"] },
  { from: "pr_draft", to: "in_code_review", actors: ["user"] },
  // O revisor pediu mudanças e o dev rodou o `/issue-pilot:dev` (o webhook só registra o pedido; 2026-12-19).
  { from: "in_code_review", to: "implementing", actors: ["user"] },
  { from: "in_code_review", to: "escalated", actors: ["webhook"] },
  { from: "in_code_review", to: "done", actors: ["webhook"] },
  { from: "escalated", to: "implementing", actors: ["user"] },
  { from: "escalated", to: "spec_generating", actors: ["user"] },
  // PR mergeado com a tarefa fora da revisão (feature 014, P4): o código já entrou no branch padrão.
  ...MERGED_OUTSIDE_REVIEW_STATES.map((from): TransitionRule => ({
    from,
    to: "done",
    actors: ["webhook"],
  })),
];

const RULES = new Map(TRANSITIONS.map((rule) => [`${rule.from}→${rule.to}`, rule]));

export type TransitionActor =
  | { type: "user" }
  /** Nome do agente como chegou em `X-Issue-Pilot-Agent`. */
  | { type: "agent"; agent: string }
  | { type: "system" }
  | { type: "webhook" }
  | { type: "scope_approver" };

/** O que muda na tarefa além do estado. Chave ausente = o campo fica como está. */
export interface TransitionEffects {
  /** Estado guardado ao entrar em `spec_generating` (para o timeout); nulo ao sair dele. */
  previousState?: IssueState | null;
  /** Zera `gate_iteration` e abre um ciclo novo (entrada em `implementing` vinda de checkpoint ou de `escalated`). */
  resetGateIteration?: true;
  /** Abre a próxima iteração de gates (`implementing → quality_check`, feature 013). */
  startGateIteration?: true;
}

export type TransitionDecision =
  | { ok: true; effects: TransitionEffects }
  /** `invalid`: a transição não existe; `actor_not_allowed`: existe, mas é de outro ator. */
  | { ok: false; error: "invalid" | "actor_not_allowed" };

/** De onde a entrada em `implementing` recomeça a contagem de iterações; `quality_check` a continua. */
const GATE_CYCLE_STARTS: readonly IssueState[] = [
  "spec_approved",
  "impl_review",
  "in_code_review",
  "escalated",
];

const kindOf = (actor: TransitionActor): string =>
  actor.type === "agent" ? `agent:${actor.agent}` : actor.type;

export function decideTransition(input: {
  from: IssueState;
  to: IssueState;
  actor: TransitionActor;
}): TransitionDecision {
  const rule = RULES.get(`${input.from}→${input.to}`);
  if (!rule) return { ok: false, error: "invalid" };
  if (!(rule.actors as readonly string[]).includes(kindOf(input.actor))) {
    return { ok: false, error: "actor_not_allowed" };
  }
  const effects: TransitionEffects = {};
  if (input.to === "spec_generating") effects.previousState = input.from;
  else if (input.from === "spec_generating") effects.previousState = null;
  if (input.to === "implementing" && GATE_CYCLE_STARTS.includes(input.from)) {
    effects.resetGateIteration = true;
  }
  if (input.to === "quality_check") effects.startGateIteration = true;
  return { ok: true, effects };
}

/** Estados de onde `/issue-pilot:spec` gera a spec (Q3 do PRD). */
export const SPEC_GENERATION_SOURCES: readonly IssueState[] = ["ready", "spec_review", "escalated"];

/** Texto da spec 011 para quem pede `spec_generating` a partir de outro estado. */
export const SPEC_WRONG_STATE_MESSAGE =
  "A spec só pode ser gerada nos estados ready, spec_review ou escalated.";

/** Estados em que `/issue-pilot:dev` trabalha; em `implementing` ele retoma, sem transição. */
export const IMPLEMENTATION_STATES: readonly IssueState[] = [
  "spec_approved",
  "implementing",
  "escalated",
];

/** Texto da spec 013 para quem pede `implementing` a partir de outro estado. */
export const IMPLEMENTATION_WRONG_STATE_MESSAGE =
  "A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor.";

/**
 * Texto do 409 `INVALID_TRANSITION` (spec 009), com os nomes técnicos dos estados. Para `spec_generating`
 * vale o texto da spec 011, e para `implementing`, o da 013.
 */
export function invalidTransitionMessage(from: IssueState, to: IssueState): string {
  if (to === "spec_generating" && !SPEC_GENERATION_SOURCES.includes(from)) {
    return SPEC_WRONG_STATE_MESSAGE;
  }
  if (to === "implementing" && !IMPLEMENTATION_STATES.includes(from)) {
    return IMPLEMENTATION_WRONG_STATE_MESSAGE;
  }
  return `Não é possível passar de ${from} para ${to}.`;
}

/**
 * Transições que só acontecem pela rota própria: salvar a spec (`save_spec`) e aprovar o plano (`approve`),
 * desde a feature 011, o delta do feedback do checkpoint 2, que o `save_spec` grava junto com
 * `impl_review → implementing` (feature 012, ADR-0015), a abertura do PR depois da aprovação do checkpoint 2
 * (`impl_review → pr_draft`) e o checkpoint 3 (`pr_draft → in_code_review`), desde a feature 014 (ADR-0018). A
 * rota genérica de transições as recusa, com ou sem o header do agente.
 */
const DEDICATED_ROUTE_TRANSITIONS: ReadonlyArray<readonly [IssueState, IssueState]> = [
  ["spec_generating", "spec_review"],
  ["spec_review", "spec_approved"],
  ["impl_review", "implementing"],
  ["impl_review", "pr_draft"],
  ["pr_draft", "in_code_review"],
];

export function hasDedicatedRoute(from: IssueState, to: IssueState): boolean {
  return DEDICATED_ROUTE_TRANSITIONS.some(([f, t]) => f === from && t === to);
}

/** Texto do 403 de transição que é de outro ator (spec 009). */
export const TRANSITION_ACTOR_NOT_ALLOWED_MESSAGE = "Você não pode fazer esta transição.";

/** `spec_generating` sem spec salva por este tempo volta ao estado anterior. */
export const SPEC_GENERATING_TIMEOUT_MS = 2 * 60 * 60 * 1000;

const TIMEOUT_TARGETS: readonly IssueState[] = ["ready", "spec_review", "escalated"];

/** Para onde o timeout leva a tarefa: o estado anterior ou, sem um válido, `ready`. */
export function timeoutTarget(previousState: IssueState | null): IssueState {
  return previousState && TIMEOUT_TARGETS.includes(previousState) ? previousState : "ready";
}
