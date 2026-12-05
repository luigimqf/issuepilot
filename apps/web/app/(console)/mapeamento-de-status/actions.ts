"use server";

import type { StatusMapping } from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";

export type SaveMappingResult =
  | { ok: true; data: StatusMapping[] }
  | { ok: false; code: string; message: string; field?: string };

/** PUT /status-mappings do padrão da empresa (o seletor de projeto chega com a feature 003). */
export async function saveStatusMappingsAction(
  mappings: Array<Pick<StatusMapping, "state" | "externalStatus" | "labels">>,
): Promise<SaveMappingResult> {
  const result = await apiFetch<{ data: StatusMapping[] }>("/status-mappings", {
    method: "PUT",
    body: { mappings },
  });
  if (!result.ok) {
    const field = result.error.details?.[0]?.field;
    return {
      ok: false,
      code: result.error.code,
      message: result.error.message,
      ...(field ? { field } : {}),
    };
  }
  revalidatePath("/mapeamento-de-status");
  return { ok: true, data: result.data.data };
}
