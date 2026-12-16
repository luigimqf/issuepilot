"use server";

import type { FirstStepId, FirstSteps } from "@issue-pilot/contracts";
import { apiFetch } from "@/lib/api";

// Sem `revalidatePath`: o bloco guarda os passos e precisa continuar montado para mostrar "Tudo pronto".

/** POST /me/first-steps/{step}/acknowledge; nulo se não foi possível marcar. */
export async function acknowledgeStepAction(step: FirstStepId): Promise<FirstSteps | null> {
  const result = await apiFetch<FirstSteps>(`/me/first-steps/${step}/acknowledge`, {
    method: "POST",
  });
  return result.ok ? result.data : null;
}

/** POST /me/first-steps/dismiss. */
export async function dismissFirstStepsAction(): Promise<boolean> {
  return (await apiFetch("/me/first-steps/dismiss", { method: "POST" })).ok;
}
