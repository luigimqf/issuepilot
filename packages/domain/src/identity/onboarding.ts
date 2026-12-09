// Onboarding guiado (RF-013; spec 008). `tenants.onboarding_step` guarda a última etapa concluída; `done`
// encerra o assistente. Concluir é continuar ou pular: o que falta de fato fica na saúde da configuração.

/** Etapas do assistente, na ordem. */
export const ONBOARDING_WIZARD_STEPS = [
  "company",
  "integrations",
  "users",
  "rules_and_documents",
  "first_project",
] as const;
export type OnboardingWizardStep = (typeof ONBOARDING_WIZARD_STEPS)[number];

/** Valores de `tenants.onboarding_step`. */
export type OnboardingStep = OnboardingWizardStep | "done";

export const ONBOARDING_STEP_LABELS: Readonly<Record<OnboardingWizardStep, string>> = {
  company: "Dados da empresa",
  integrations: "Integrações",
  users: "Usuários",
  rules_and_documents: "Regras e documentos",
  first_project: "Primeiro projeto",
};

/** Etapa em que o assistente abre, dada a última concluída; nulo = não há assistente a mostrar. */
export function currentOnboardingStep(
  lastCompleted: OnboardingStep | null,
): OnboardingWizardStep | null {
  if (lastCompleted === null) return ONBOARDING_WIZARD_STEPS[0];
  if (lastCompleted === "done") return null;
  return ONBOARDING_WIZARD_STEPS[ONBOARDING_WIZARD_STEPS.indexOf(lastCompleted) + 1] ?? null;
}

/** Valor a gravar ao concluir (ou pular) a etapa: ela mesma, ou `done` se era a última. */
export function nextOnboardingStep(completed: OnboardingWizardStep): OnboardingStep {
  return completed === ONBOARDING_WIZARD_STEPS[ONBOARDING_WIZARD_STEPS.length - 1]
    ? "done"
    : completed;
}
