"use server";

import { nextOnboardingStep, type OnboardingWizardStep } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";

export type StepResult = { ok: true } | { ok: false };

/**
 * PATCH /tenant: grava a etapa do assistente como concluída (continuar e pular são a mesma coisa; a última
 * grava `done`). Sem `revalidatePath`: o assistente guarda a etapa atual e precisa continuar montado para
 * mostrar a mensagem de conclusão.
 */
export async function completeOnboardingStepAction(
  step: OnboardingWizardStep,
): Promise<StepResult> {
  const result = await apiFetch("/tenant", {
    method: "PATCH",
    body: { onboardingStep: nextOnboardingStep(step) },
  });
  return { ok: result.ok };
}
