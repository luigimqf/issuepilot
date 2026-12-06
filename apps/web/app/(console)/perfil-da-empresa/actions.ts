"use server";

import type { CompanyProfile } from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";

export type SaveResult = { ok: true } | { ok: false; message: string; field?: string };

/** PUT /company-profile: substitui o perfil inteiro. Erros voltam com a mensagem em pt-BR do contrato. */
export async function saveCompanyProfileAction(input: CompanyProfile): Promise<SaveResult> {
  const result = await apiFetch("/company-profile", { method: "PUT", body: input });
  if (result.ok) {
    revalidatePath("/perfil-da-empresa");
    return { ok: true };
  }
  const field = result.error.details?.[0]?.field;
  return { ok: false, message: result.error.message, ...(field ? { field } : {}) };
}
