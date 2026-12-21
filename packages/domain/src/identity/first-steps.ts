// Primeiros passos do usuário (feature 016, RF-030). Puro: os passos saem das permissões efetivas, como o menu,
// e não do nome do papel. Os ids existem também em `packages/contracts` (um teste da API confere).
import { currentOnboardingStep, type OnboardingStep } from "./onboarding.js";
import { can, type EffectivePermission, type Permission } from "./permissions.js";

interface StepDefinition {
  /** Quem vê: uma destas permissões, em qualquer escopo. */
  anyOf: readonly Permission[];
  /** A pessoa marca como feito; os outros saem do estado dela. */
  informative: boolean;
}

const STEPS = {
  link_jira_account: { anyOf: ["pipeline.execute"], informative: false },
  install_plugin: { anyOf: ["pipeline.execute"], informative: false },
  check_repository: { anyOf: ["pipeline.execute"], informative: true },
  review_rules: { anyOf: ["rules.manage"], informative: true },
  review_issue_templates: { anyOf: ["issue_templates.manage"], informative: true },
  review_pending_approvals: {
    anyOf: ["overrides.approve", "scope_changes.approve"],
    informative: true,
  },
  // Feature 015 (pendência da 016, P4): o passo de quem lê a auditoria.
  review_audit: { anyOf: ["audit.read"], informative: true },
} as const satisfies Record<string, StepDefinition>;

export type FirstStepId = keyof typeof STEPS;

/** Na ordem em que aparecem. */
export const FIRST_STEP_IDS = Object.keys(STEPS) as readonly FirstStepId[];

export const isInformativeStep = (step: FirstStepId): boolean => STEPS[step].informative;

export interface FirstStepsFacts {
  trackerAccountLinked: boolean;
  hasActiveCliToken: boolean;
  /** Passos informativos que a pessoa marcou (valores desconhecidos são ignorados). */
  acknowledged: readonly string[];
  dismissed: boolean;
  /** `tenants.onboarding_step`: o assistente fica aberto, para quem tem `users.manage`, até `done`. */
  onboardingStep: OnboardingStep | null;
}

export interface FirstStepState {
  id: FirstStepId;
  done: boolean;
  informative: boolean;
}

export function firstStepsFor(
  permissions: readonly EffectivePermission[],
  facts: FirstStepsFacts,
): { visible: boolean; steps: FirstStepState[] } {
  const isDone = (id: FirstStepId): boolean => {
    if (id === "link_jira_account") return facts.trackerAccountLinked;
    if (id === "install_plugin") return facts.hasActiveCliToken;
    return facts.acknowledged.includes(id);
  };
  const held = new Set<Permission>(permissions.map((p) => p.permission));
  const steps = FIRST_STEP_IDS.filter((id) => STEPS[id].anyOf.some((p) => held.has(p))).map(
    (id) => ({ id, done: isDone(id), informative: STEPS[id].informative }),
  );
  const wizardOpen =
    can(permissions, "users.manage") && currentOnboardingStep(facts.onboardingStep) !== null;
  return {
    visible: !facts.dismissed && !wizardOpen && steps.some((step) => !step.done),
    steps,
  };
}
