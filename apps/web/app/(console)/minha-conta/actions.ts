"use server";

import type { AccountLinkStart, LinkedAccountProvider } from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";
import { setOAuthBindingCookie } from "@/lib/oauth-binding";

export type AccountActionResult<T = undefined> =
  { ok: true; data: T } | { ok: false; message: string };

/** POST /me/linked-accounts/{provider}/link: devolve a URL do login no fornecedor. */
export async function startLinkAction(
  provider: LinkedAccountProvider,
): Promise<AccountActionResult<string>> {
  const result = await apiFetch<AccountLinkStart>(`/me/linked-accounts/${provider}/link`, {
    method: "POST",
  });
  if (!result.ok) return { ok: false, message: result.error.message };
  await setOAuthBindingCookie(provider, result.data.stateBinding);
  return { ok: true, data: result.data.authorizeUrl };
}

/** DELETE /me/linked-accounts/{provider}. */
export async function unlinkAction(provider: LinkedAccountProvider): Promise<AccountActionResult> {
  const result = await apiFetch(`/me/linked-accounts/${provider}`, { method: "DELETE" });
  if (!result.ok) return { ok: false, message: result.error.message };
  revalidatePath("/minha-conta");
  return { ok: true, data: undefined };
}
