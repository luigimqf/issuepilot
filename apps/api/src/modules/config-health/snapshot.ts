// Retrato da configuração para a saúde (RF-012; spec 008): lê, numa transação do tenant, só o que está gravado
// (nenhuma chamada a Jira ou GitHub). Quem decide o que está pendente é `evaluateConfigHealth`, no domínio.
import {
  companyProfilesRepo,
  consistencyFindingsRepo,
  integrationsRepo,
  issueTemplatesRepo,
  knowledgeRepo,
  projectProfilesRepo,
  repositoryProfilesRepo,
  rulesRepo,
  statusMappingsRepo,
  type IntegrationRow,
  type RepositoryRow,
  type Tx,
} from "@issue-pilot/db";
import {
  ISSUE_STATES,
  ISSUE_TYPES,
  missingScopes,
  resolveEffectiveTemplates,
  resolveRepositoryProfile,
  type HealthSnapshot,
  type IntegrationHealthSnapshot,
} from "@issue-pilot/domain";
import { requiredScopesFor } from "../integrations/mappers.js";

/** Escopo do relatório: só o tenant, um projeto com os repositórios dele, ou um repositório. */
export interface HealthScope {
  projectId: string | null;
  repositories: RepositoryRow[];
}

const blank = (value: string | null | undefined) => !value || value.trim() === "";

function integrationState(row: IntegrationRow | undefined): IntegrationHealthSnapshot | null {
  if (!row) return null;
  return {
    status: row.status,
    missingScopes: missingScopes(requiredScopesFor(row.provider), row.grantedScopes),
  };
}

export async function loadHealthSnapshot(
  tx: Tx,
  scope: HealthScope,
  options: { appUrl: string; plugin?: { version: string; minVersion: string } },
): Promise<HealthSnapshot> {
  const { projectId, repositories } = scope;
  const repositoryIds = repositories.map((repo) => repo.id);

  const integrations = await integrationsRepo.listIntegrations(tx);
  // Mapeamento efetivo: com projeto no escopo, a sobreposição dele conta junto com o padrão do tenant
  // (um estado está coberto se tem linha num dos dois); sem projeto, só o padrão.
  const mapped = new Set(
    (await statusMappingsRepo.listStatusMappings(tx, projectId)).map((m) => m.state),
  );

  // Regras ativas que valem no escopo: as do tenant e, com projeto, as dele e as dos repositórios do relatório.
  const active = (await rulesRepo.listActiveRules(tx)).filter(
    (rule) =>
      rule.scopeType === "tenant" ||
      (rule.scopeType === "project" && rule.scopeId === projectId) ||
      (rule.scopeType === "repository" && repositoryIds.includes(rule.scopeId ?? "")),
  );
  // Cada achado regra × regra vem uma vez por lado: só entra o par com as duas regras no escopo.
  const sides = await consistencyFindingsRepo.listOpenFindingsForRules(
    tx,
    active.map((rule) => rule.id),
  );
  const pairs = new Map<string, typeof sides>();
  for (const side of sides) pairs.set(side.findingId, [...(pairs.get(side.findingId) ?? []), side]);
  const conflicts = [...pairs.values()]
    .filter((pair) => pair.length === 2)
    .map((pair) => {
      // Cada lado traz o título e a versão da outra regra.
      const [a, b] = [...pair].sort((x, y) => x.otherRuleTitle.localeCompare(y.otherRuleTitle));
      return {
        aTitle: a!.otherRuleTitle,
        aVersion: a!.otherRuleVersion,
        bTitle: b!.otherRuleTitle,
        bVersion: b!.otherRuleVersion,
      };
    });

  const templateRows = await issueTemplatesRepo.listTemplates(tx, { projectId });
  const templates = resolveEffectiveTemplates(
    templateRows.filter((template) => template.projectId === null),
    templateRows.filter((template) => template.projectId !== null),
  );
  const withTemplate = new Set(templates.map((template) => template.issueType));

  const company = await companyProfilesRepo.findCompanyProfile(tx);

  const projectProfile = projectId
    ? await projectProfilesRepo.findProjectProfile(tx, projectId)
    : null;
  const ownProfiles = new Map(
    (projectId ? await repositoryProfilesRepo.listByProject(tx, projectId) : []).map((profile) => [
      profile.repositoryId,
      profile,
    ]),
  );
  const claudeMdFindings = await consistencyFindingsRepo.listOpenClaudeMdFindings(
    tx,
    repositoryIds,
  );

  return {
    appUrl: options.appUrl,
    ...(options.plugin ? { plugin: options.plugin } : {}),
    integrations: {
      issueTracker: integrationState(integrations.find((row) => row.kind === "issue_tracker")),
      git: integrationState(integrations.find((row) => row.kind === "git")),
    },
    statusMappingMissingStates: ISSUE_STATES.filter((state) => !mapped.has(state)),
    rules: { activeCount: active.length, conflicts },
    failedDocuments: await knowledgeRepo.countFailedDocuments(tx, {
      ...(projectId ? { projectId } : {}),
      repositoryIds,
    }),
    templates: {
      missingTypes: ISSUE_TYPES.filter((type) => !withTemplate.has(type)),
      hasRequiredField: templates.some((template) => template.fields.some((f) => f.required)),
    },
    definitionOfReadyCount: company?.definitionOfReady.length ?? 0,
    ...(projectId
      ? {
          project: {
            id: projectId,
            missingConventions: [
              ...(blank(projectProfile?.branchConvention) ? ["branch"] : []),
              ...(blank(projectProfile?.commitConvention) ? ["commit"] : []),
              ...(blank(projectProfile?.prConvention) ? ["PR"] : []),
            ],
          },
        }
      : {}),
    repositories: repositories.map((repo) => {
      // Perfil efetivo: o próprio, por inteiro, ou o do projeto (nunca o do projeto direto).
      const profile = resolveRepositoryProfile(projectProfile, ownProfiles.get(repo.id) ?? null);
      return {
        id: repo.id,
        fullName: repo.fullName,
        claudeMd: { status: repo.claudeMdStatus, missingSections: repo.claudeMdMissingSections },
        claudeMdConflicts: claudeMdFindings
          .filter((finding) => finding.repositoryId === repo.id)
          .map((finding) => ({
            ruleTitle: finding.ruleTitle,
            ruleVersion: finding.ruleVersion,
            explanation: finding.explanation,
          })),
        profile: {
          stack: profile.stack,
          testCommand: profile.testCommand,
          lintCommand: profile.lintCommand,
          buildCommand: profile.buildCommand,
        },
      };
    }),
  };
}
