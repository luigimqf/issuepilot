import type { FirstSteps as FirstStepsData, LinkedAccount } from "@issue-pilot/contracts";
import { can, currentOnboardingStep } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { FirstSteps } from "./inicio/first-steps";
import { loadHealth } from "./inicio/health-loader";
import { HealthScreen } from "./inicio/health-screen";
import { OnboardingWizard } from "./inicio/onboarding-wizard";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Tela Início. Quem tem `config_health.read` (no tenant ou em algum projeto) vê a Saúde da configuração
 * (RF-012; mockup design/telas/saude-da-configuracao.html), com o projeto escolhido em `?projeto=<id>`; os
 * outros papéis continuam com a saudação. Acima dela, quem tem `users.manage` vê o assistente de onboarding
 * (RF-013; mockup design/telas/onboarding.html) enquanto `tenants.onboarding_step` não for `done`. No lugar dele,
 * para os demais, ficam os Primeiros passos (RF-030; mockup design/telas/inicio.html), quando há algum a mostrar.
 */
export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { me } = result;

  const onboardingStep = can(me.permissions, "users.manage")
    ? currentOnboardingStep(me.tenant.onboardingStep ?? null)
    : null;
  const top = onboardingStep ? (
    <OnboardingWizard initialStep={onboardingStep} />
  ) : (
    await firstSteps()
  );

  if (!me.permissions.some((p) => p.permission === "config_health.read")) {
    return (
      <div>
        {top}
        <h1 className="text-xl font-semibold">{me.tenant.name}</h1>
        <p className="mt-1 text-muted-foreground">Olá, {me.user.name.split(" ")[0]}.</p>
      </div>
    );
  }

  const { projects, projectId, checks } = await loadHealth(
    apiFetch,
    me.permissions,
    await searchParams,
  );

  return (
    <>
      {top}
      <HealthScreen projects={projects} projectId={projectId} checks={checks} />
    </>
  );
}

/** Bloco Primeiros passos, se houver o que mostrar. Falha ao carregar não impede o Início: o bloco só não aparece. */
async function firstSteps() {
  const steps = await apiFetch<FirstStepsData>("/me/first-steps");
  if (!steps.ok || !steps.data.visible) return null;
  const accounts = await apiFetch<{ data: LinkedAccount[] }>("/me/linked-accounts");
  const jira = accounts.ok ? accounts.data.data.find((a) => a.provider === "jira") : undefined;
  return <FirstSteps initial={steps.data} trackerAvailable={jira?.available ?? true} />;
}
