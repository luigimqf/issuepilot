// Retrato da configuração para a saúde (RF-012; spec 008): lê, numa transação do tenant, só o que está gravado
// (nenhuma chamada a Jira ou GitHub). Quem decide o que está pendente é `evaluateConfigHealth`, no domínio.
import {
  companyProfilesRepo,
  consistencyFindingsRepo,
  integrationsRepo,
  issuesRepo,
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

/**
 * Nomes dos status mapeados que não existem mais no Jira (feature 009): estados com tarefa do escopo cuja
 * sincronização falhou por `status_not_found`, com o status do mapeamento efetivo do projeto da tarefa.
 * Na ordem dos estados da pipeline, sem repetição.
 */
async function loadStaleMappedStatuses(tx: Tx, projectId: string | null): Promise<string[]> {
  const stale = await issuesRepo.listStaleMappedStates(tx, projectId);
  if (stale.length === 0) return [];
  const mappings = await statusMappingsRepo.listAllStatusMappings(tx);
  const names = stale
    .map(({ projectId: issueProjectId, state }) => {
      const row =
        mappings.find((m) => m.projectId === issueProjectId && m.state === state) ??
        mappings.find((m) => m.projectId === null && m.state === state);
      return { state, name: row?.externalStatusName ?? row?.externalStatus ?? null };
    })
    .filter((entry): entry is { state: (typeof stale)[number]["state"]; name: string } =>
      Boolean(entry.name),
    )
    .sort((a, b) => ISSUE_STATES.indexOf(a.state) - ISSUE_STATES.indexOf(b.state))
    .map((entry) => entry.name);
  return [...new Set(names)];
}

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
  const issueTracker = integrations.find((row) => row.kind === "issue_tracker");
  // O webhook é do tenant (um por integração), então vale em qualquer escopo do relatório.
  const webhookRegistered =
    issueTracker !== undefined &&
    issueTracker.webhookExternalIds.length > 0 &&
    (issueTracker.webhookExpiresAt === null || issueTracker.webhookExpiresAt > new Date());
  const issueTrackerWebhookMissing =
    issueTracker?.status === "connected" &&
    !webhookRegistered &&
    (await integrationsRepo.listMappedIssueTrackerProjectKeys(tx)).length > 0;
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
      issueTracker: integrationState(issueTracker),
      git: integrationState(integrations.find((row) => row.kind === "git")),
    },
    statusMappingMissingStates: ISSUE_STATES.filter((state) => !mapped.has(state)),
    staleMappedStatuses: await loadStaleMappedStatuses(tx, projectId),
    issueTrackerWebhookMissing,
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
