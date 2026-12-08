"use server";

import { apiFetch } from "@/lib/api";

export type ApproveResult = { ok: true } | { ok: false; status: number; message: string };

/** Confirma o código do device flow com a sessão do console (POST /cli/device-authorizations/{code}/approve). */
export async function approveDeviceAction(
  userCode: string,
  tenantId: string | null,
): Promise<ApproveResult> {
  const result = await apiFetch(
    `/cli/device-authorizations/${encodeURIComponent(userCode)}/approve`,
    { method: "POST", body: tenantId ? { tenantId } : {} },
  );
  if (result.ok) return { ok: true };
  return { ok: false, status: result.status, message: result.error.message };
}
