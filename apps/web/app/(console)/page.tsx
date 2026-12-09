import { can, currentOnboardingStep } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { loadHealth } from "./inicio/health-loader";
import { HealthScreen } from "./inicio/health-screen";
import { OnboardingWizard } from "./inicio/onboarding-wizard";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Tela Início. Quem tem `config_health.read` (no tenant ou em algum projeto) vê a Saúde da configuração
 * (RF-012; mockup design/telas/saude-da-configuracao.html), com o projeto escolhido em `?projeto=<id>`; os
 * outros papéis continuam com a saudação. Acima dela, quem tem `users.manage` vê o assistente de onboarding
 * (RF-013; mockup design/telas/onboarding.html) enquanto `tenants.onboarding_step` não for `done`.
 */
export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { me } = result;

  const onboardingStep = can(me.permissions, "users.manage")
    ? currentOnboardingStep(me.tenant.onboardingStep ?? null)
    : null;
  const wizard = onboardingStep && <OnboardingWizard initialStep={onboardingStep} />;

  if (!me.permissions.some((p) => p.permission === "config_health.read")) {
    return (
      <div>
        {wizard}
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
      {wizard}
      <HealthScreen projects={projects} projectId={projectId} checks={checks} />
    </>
  );
}
