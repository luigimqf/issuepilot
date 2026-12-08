"use server";

import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";

export type RevokeResult = { ok: true } | { ok: false; message: string };

/** Revoga um token de CLI do próprio usuário (DELETE /cli/tokens/{id}). */
export async function revokeDeviceAction(tokenId: string): Promise<RevokeResult> {
  const result = await apiFetch(`/cli/tokens/${encodeURIComponent(tokenId)}`, {
    method: "DELETE",
  });
  if (!result.ok) return { ok: false, message: result.error.message };
  revalidatePath("/meus-dispositivos");
  return { ok: true };
}
