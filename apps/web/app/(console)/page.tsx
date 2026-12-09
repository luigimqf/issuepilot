import type { HealthReport, Project } from "@issue-pilot/contracts";
import { can, currentOnboardingStep } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { parseProject } from "./inicio/health-options";
import { HealthScreen } from "./inicio/health-screen";
import { OnboardingWizard } from "./inicio/onboarding-wizard";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PROJECT_PAGE_SIZE = 100;

/** Projetos ativos que o usuário enxerga (a lista da API já vem filtrada pelo acesso). */
async function visibleProjects(): Promise<Project[]> {
  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const listed = await apiFetch<{ data: Project[]; meta: { total: number } }>(
      `/projects?pageSize=${PROJECT_PAGE_SIZE}&page=${page}`,
    );
    if (!listed.ok) throw new Error("Não foi possível carregar os projetos.");
    projects.push(...listed.data.data);
    if (projects.length >= listed.data.meta.total || listed.data.data.length === 0) break;
  }
  return projects;
}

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

  const projects = (await visibleProjects())
    .filter((project) => can(me.permissions, "config_health.read", project.id))
    .map(({ id, name }) => ({ id, name }));
  const projectId = parseProject(await searchParams, projects);
  const report = await apiFetch<HealthReport>(
    projectId ? `/config-health?projectId=${projectId}` : "/config-health",
  );

  return (
    <>
      {wizard}
      <HealthScreen
        projects={projects}
        projectId={projectId}
        checks={report.ok ? report.data.checks : null}
      />
    </>
  );
}
