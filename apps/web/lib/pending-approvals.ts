import "server-only";
import type { Override, ScopeChange } from "@issue-pilot/contracts";
import { cache } from "react";
import { approvalTabsFor } from "@/app/(console)/aprovacoes-pendentes/approval-options";
import { apiFetch } from "./api";
import { loadMe } from "./me";

export interface PendingApprovals {
  /** Nulo: a pessoa não decide overrides. */
  overrides: Override[] | null;
  /** Nulo: a pessoa não decide mudanças de escopo. */
  scopeChanges: ScopeChange[] | null;
  /** Alguma das listas não pôde ser lida (a tela avisa; o menu só deixa de mostrar o selo). */
  failed: boolean;
}

/**
 * Overrides e mudanças de escopo aguardando a decisão de quem está logado (feature 012), uma vez por
 * requisição: o layout usa a contagem no selo do menu e a tela Aprovações pendentes usa as listas.
 */
export const loadPendingApprovals = cache(async (): Promise<PendingApprovals> => {
  const result = await loadMe();
  const tabs = result.kind === "ok" ? approvalTabsFor(result.me.permissions) : [];
  const [overrides, scopeChanges] = await Promise.all([
    tabs.includes("overrides")
      ? apiFetch<{ data: Override[] }>("/overrides?status=requested")
      : null,
    tabs.includes("escopo")
      ? apiFetch<{ data: ScopeChange[] }>("/scope-changes?status=pending")
      : null,
  ]);
  return {
    overrides: overrides?.ok ? overrides.data.data : overrides ? [] : null,
    scopeChanges: scopeChanges?.ok ? scopeChanges.data.data : scopeChanges ? [] : null,
    failed: Boolean((overrides && !overrides.ok) || (scopeChanges && !scopeChanges.ok)),
  };
});

/** Quantos pedidos esperam a decisão da pessoa (selo do menu). */
export const pendingApprovalsCount = (pending: PendingApprovals) =>
  (pending.overrides?.length ?? 0) + (pending.scopeChanges?.length ?? 0);
