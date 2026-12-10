// Sincronização do estado da tarefa com o issue tracker (RF-014; spec 009): do mapeamento efetivo e do que
// o tracker mostra hoje para o que aplicar. Puro: o worker lê, chama o adapter e grava.
import type { EffectiveStatusMapping, IssueState } from "../integrations/status-mapping.js";

export interface ExternalIssueSnapshot {
  statusId: string;
  labels: readonly string[];
}

export interface ExternalSyncPlan {
  /** Status mapeado do estado atual; nulo = o estado só tem labels (o status não muda). */
  statusId: string | null;
  /** O status do tracker é diferente do mapeado. */
  transition: boolean;
  /** Labels finais da tarefa no tracker. */
  labels: string[];
  setLabels: boolean;
}

export interface ExternalSyncInput {
  state: IssueState;
  /** Mapeamento efetivo do projeto (sobreposição do projeto sobre o padrão do tenant). */
  mapping: readonly EffectiveStatusMapping[];
  current: ExternalIssueSnapshot;
}

/**
 * Labels: saem as de todos os estados do mapeamento efetivo, entram as do estado atual e as demais (a
 * label de opt-in, as do time) ficam, na ordem em que estavam.
 */
export function planExternalSync(input: ExternalSyncInput): ExternalSyncPlan {
  const entry = input.mapping.find((m) => m.state === input.state);
  const statusId = entry?.externalStatus ?? null;
  const managed = new Set(input.mapping.flatMap((m) => m.labels));
  const wanted = entry?.labels ?? [];
  const labels = [
    ...new Set([...input.current.labels.filter((label) => !managed.has(label)), ...wanted]),
  ];
  const sameLabels =
    labels.length === input.current.labels.length &&
    [...labels].sort().join("\n") === [...input.current.labels].sort().join("\n");
  return {
    statusId,
    transition: statusId !== null && statusId !== input.current.statusId,
    labels,
    setLabels: !sameLabels,
  };
}

/** O tracker já mostra o status e as labels do estado atual. */
export function isInSync(input: ExternalSyncInput): boolean {
  const plan = planExternalSync(input);
  return !plan.transition && !plan.setLabels;
}

/** Tentativas do job de sincronização e do de comentário (RF-014). */
export const SYNC_MAX_ATTEMPTS = 8;
export const SYNC_DEFAULT_BACKOFF_BASE_MS = 60_000;
export const SYNC_MAX_BACKOFF_MS = 60 * 60_000;

/** Espera antes da próxima tentativa: dobra a cada falha (1, 2, 4… min), com teto de 1 h. */
export function syncBackoffMs(
  attemptsMade: number,
  baseMs: number = SYNC_DEFAULT_BACKOFF_BASE_MS,
): number {
  const exponent = Math.min(Math.max(attemptsMade, 1) - 1, 30);
  return Math.min(baseMs * 2 ** exponent, SYNC_MAX_BACKOFF_MS);
}

/** Códigos gravados em `issues.external_sync_error` (contracts/modelo-de-dados.md › Issue). */
export const EXTERNAL_SYNC_ERRORS = [
  "status_not_found",
  "transition_unavailable",
  "not_found",
  "forbidden",
  "revoked",
  "disconnected",
  "unavailable",
] as const;
export type ExternalSyncError = (typeof EXTERNAL_SYNC_ERRORS)[number];

/** Falhas que não se resolvem sozinhas: `failed` na hora, sem as 8 tentativas. */
export const UNRECOVERABLE_SYNC_ERRORS: readonly ExternalSyncError[] = ["revoked", "disconnected"];
