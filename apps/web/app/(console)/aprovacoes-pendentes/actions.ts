"use server";

import type { Override, ScopeChange } from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";
import { APPROVALS_PATH } from "./approval-options";

export type ActionResult = { ok: true } | { ok: false; code: string; message: string };

/** Decide pela API com a sessão de quem está no console; o erro volta com o texto em pt-BR do contrato. */
async function decide<T>(path: string, decision: string, note: string): Promise<ActionResult> {
  const trimmed = note.trim();
  const result = await apiFetch<T>(path, {
    method: "POST",
    body: { decision, ...(trimmed ? { note: trimmed } : {}) },
  });
  if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message };
  // A lista e o selo do menu (layout) mudam.
  revalidatePath(APPROVALS_PATH, "layout");
  return { ok: true };
}

export async function decideOverrideAction(
  overrideId: string,
  decision: "approved" | "denied",
  note: string,
): Promise<ActionResult> {
  return decide<Override>(`/overrides/${encodeURIComponent(overrideId)}/decision`, decision, note);
}

export async function decideScopeChangeAction(
  scopeChangeId: string,
  decision: "approved" | "rejected",
  note: string,
): Promise<ActionResult> {
  return decide<ScopeChange>(
    `/scope-changes/${encodeURIComponent(scopeChangeId)}/decision`,
    decision,
    note,
  );
}
