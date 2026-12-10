// Saúde da configuração (RF-012; spec 008): do retrato da configuração para a lista de itens, em ordem.
// Sem I/O e sem fornecedor: a API monta o retrato com o que está gravado e esta função só decide.
import { ISSUE_STATE_LABELS, type IssueState } from "../integrations/status-mapping.js";
import { ISSUE_TYPE_LABELS, type IssueType } from "../issue-templates/template.js";
import { formatMissingSections, type ClaudeMdStatus } from "../projects/claude-md.js";
import {
  HEALTH_CHECK_CATALOG,
  HEALTH_RESOLVE_PATHS,
  healthCheckPriority,
  type HealthCheckDefinition,
  type HealthGroup,
  type ServerHealthCheckKey,
} from "./catalog.js";
import { isPluginVersionSupported } from "./plugin-version.js";

export type HealthStatus = "ok" | "warning" | "missing";

/** Um item do relatório (`HealthCheck` no contrato). */
export interface HealthCheckResult {
  key: string;
  group: HealthGroup;
  title: string;
  status: HealthStatus;
  blocking: boolean;
  priority: number;
  /** O que está pendente; quando o item está ok, repete o título. */
  message: string;
  nextStep: string | null;
  resolveUrl: string | null;
  repositoryId: string | null;
  repositoryFullName: string | null;
}

export interface IntegrationHealthSnapshot {
  status: "connected" | "error" | "disconnected";
  /** Escopos (Jira) ou permissões (GitHub) exigidos que a conexão não tem. */
  missingScopes: readonly string[];
}

export interface RepositoryHealthSnapshot {
  id: string;
  fullName: string;
  claudeMd: { status: ClaudeMdStatus; missingSections: readonly string[] };
  /** Achados abertos `claude_md_rule` do repositório. */
  claudeMdConflicts: ReadonlyArray<{ ruleTitle: string; ruleVersion: number; explanation: string }>;
  /** Perfil efetivo do repositório: o próprio, por inteiro, ou o do projeto. */
  profile: {
    stack: string | null;
    testCommand: string | null;
    lintCommand: string | null;
    buildCommand: string | null;
  };
}

/** Retrato da configuração, no escopo pedido (tenant, projeto ou um repositório). */
export interface HealthSnapshot {
  /** Endereço do console (`APP_URL`), para o link "Resolver". */
  appUrl: string;
  /** Só quando o plugin informa a versão. */
  plugin?: { version: string; minVersion: string };
  integrations: {
    issueTracker: IntegrationHealthSnapshot | null;
    git: IntegrationHealthSnapshot | null;
  };
  /** Estados da pipeline sem linha no mapeamento padrão do tenant. */
  statusMappingMissingStates: readonly IssueState[];
  /**
   * Nomes dos status mapeados que não existem mais no issue tracker, na ordem dos estados da pipeline: há
   * tarefa do escopo com a sincronização `failed` por `status_not_found` (feature 009).
   */
  staleMappedStatuses: readonly string[];
  /**
   * O Jira está conectado e há projeto ativo com chave do Jira, mas a integração não tem webhook registrado
   * (ou ele venceu): as mudanças feitas no Jira não chegam.
   */
  issueTrackerWebhookMissing: boolean;
  rules: {
    /** Regras ativas que valem no escopo. */
    activeCount: number;
    /** Achados abertos `rule_rule` entre regras do escopo. */
    conflicts: ReadonlyArray<{
      aTitle: string;
      aVersion: number;
      bTitle: string;
      bVersion: number;
    }>;
  };
  /** Documentos não arquivados do escopo com a versão atual `failed`. */
  failedDocuments: number;
  templates: {
    /** Tipos sem template efetivo no escopo. */
    missingTypes: readonly IssueType[];
    /** Algum template efetivo tem campo obrigatório. */
    hasRequiredField: boolean;
  };
  /** Critérios da Definition of Ready no perfil da empresa. */
  definitionOfReadyCount: number;
  /** Ausente na forma só do tenant. */
  project?: {
    id: string;
    /** Convenções vazias no perfil do projeto: "branch", "commit" e/ou "PR". */
    missingConventions: readonly string[];
  };
  repositories: readonly RepositoryHealthSnapshot[];
}

const DEFINITIONS = new Map<ServerHealthCheckKey, HealthCheckDefinition>(
  HEALTH_CHECK_CATALOG.map((definition) => [definition.key, definition]),
);

const blank = (value: string | null | undefined) => !value || value.trim() === "";

interface Repo {
  id: string;
  fullName: string;
}

export function evaluateConfigHealth(snapshot: HealthSnapshot): HealthCheckResult[] {
  const checks: HealthCheckResult[] = [];

  /** `pending` nulo = item ok. */
  const add = (key: ServerHealthCheckKey, pending: string | null, repo: Repo | null = null) => {
    const definition = DEFINITIONS.get(key)!;
    const path = definition.resolve ? HEALTH_RESOLVE_PATHS[definition.resolve] : null;
    // Templates do projeto: a tela abre já no projeto.
    const query =
      definition.resolve === "issue_templates" && snapshot.project
        ? `?projeto=${snapshot.project.id}`
        : "";
    checks.push({
      key,
      group: definition.group,
      title: definition.title,
      status: pending === null ? "ok" : definition.blocking ? "missing" : "warning",
      blocking: definition.blocking,
      priority: healthCheckPriority(key),
      message: pending ?? definition.title,
      nextStep: pending === null ? null : definition.nextStep,
      resolveUrl: pending === null || path === null ? null : `${snapshot.appUrl}${path}${query}`,
      repositoryId: repo?.id ?? null,
      repositoryFullName: repo?.fullName ?? null,
    });
  };

  // ── Ambiente do plugin ──
  if (snapshot.plugin) {
    const { version, minVersion } = snapshot.plugin;
    add(
      "plugin.version",
      isPluginVersionSupported(version, minVersion)
        ? null
        : `Atualize o plugin Issue-Pilot para a versão ${minVersion} ou superior.`,
    );
  }

  // ── Integrações ──
  const integration = (
    state: IntegrationHealthSnapshot | null,
    name: "Jira" | "GitHub",
    keys: {
      connected: ServerHealthCheckKey;
      credentials: ServerHealthCheckKey;
      scopes: ServerHealthCheckKey;
    },
  ) => {
    const connected = state !== null && state.status !== "disconnected";
    add(keys.connected, connected ? null : `O ${name} não está conectado.`);
    // Sem conexão não há o que dizer de credenciais nem de escopos.
    if (!connected) return;
    add(
      keys.credentials,
      state.status === "error" ? `Não foi possível acessar o ${name} com a conexão atual.` : null,
    );
    const missing = state.missingScopes.join(", ");
    add(
      keys.scopes,
      state.missingScopes.length === 0
        ? null
        : name === "Jira"
          ? `A conexão com o Jira não tem todas as permissões necessárias: ${missing}.`
          : `A instalação do GitHub não tem todas as permissões necessárias: ${missing}.`,
    );
  };
  integration(snapshot.integrations.issueTracker, "Jira", {
    connected: "integrations.issue_tracker_connected",
    credentials: "integrations.issue_tracker_credentials",
    scopes: "integrations.issue_tracker_scopes",
  });
  integration(snapshot.integrations.git, "GitHub", {
    connected: "integrations.git_connected",
    credentials: "integrations.git_credentials",
    scopes: "integrations.git_scopes",
  });
  // Só com o Jira conectado e saudável: sem conexão ou sem acesso, os itens acima já dizem o que fazer.
  if (snapshot.integrations.issueTracker?.status === "connected") {
    add(
      "integrations.issue_tracker_webhook",
      snapshot.issueTrackerWebhookMissing
        ? "O Jira não está avisando sobre as mudanças nas tarefas."
        : null,
    );
  }
  add(
    "integrations.status_mapping",
    snapshot.statusMappingMissingStates.length === 0
      ? null
      : `O mapeamento de status não cobre todos os estados da pipeline: ${snapshot.statusMappingMissingStates.map((state) => ISSUE_STATE_LABELS[state]).join(", ")}.`,
  );
  add(
    "integrations.status_sync",
    snapshot.staleMappedStatuses.length === 0
      ? null
      : `Mapeamento de status desatualizado: o status "${snapshot.staleMappedStatuses[0]}" não existe mais no Jira.`,
  );

  // ── Por repositório: CLAUDE.md e perfil efetivo ──
  const repositories = [...snapshot.repositories].sort((a, b) =>
    a.fullName.localeCompare(b.fullName),
  );
  for (const repository of repositories) {
    const repo = { id: repository.id, fullName: repository.fullName };
    const { status, missingSections } = repository.claudeMd;
    add(
      "claude_md.present",
      status === "missing"
        ? `O repositório ${repo.fullName} não tem CLAUDE.md na raiz do branch padrão.`
        : status === "unknown"
          ? `O CLAUDE.md de ${repo.fullName} ainda não foi verificado.`
          : null,
      repo,
    );
    if (status === "unknown") {
      // O arquivo pode existir: o próximo passo é revalidar, não criar.
      checks[checks.length - 1]!.nextStep = 'Abra Projetos e use "Revalidar" no repositório.';
    }
    if (status === "valid" || status === "invalid") {
      add(
        "claude_md.sections",
        status === "invalid"
          ? `CLAUDE.md incompleto em ${repo.fullName}: faltam ${formatMissingSections(missingSections)}.`
          : null,
        repo,
      );
      if (repository.claudeMdConflicts.length === 0) {
        add("claude_md.rule_conflicts", null, repo);
      }
      for (const conflict of repository.claudeMdConflicts) {
        add(
          "claude_md.rule_conflicts",
          `O CLAUDE.md de ${repo.fullName} conflita com a regra "${conflict.ruleTitle}" (versão ${conflict.ruleVersion}): ${conflict.explanation}`,
          repo,
        );
      }
    }

    const { profile } = repository;
    add(
      "project_profile.test_command",
      blank(profile.testCommand) ? `O perfil de ${repo.fullName} não tem comando de teste.` : null,
      repo,
    );
    add(
      "project_profile.stack",
      blank(profile.stack) ? `O perfil de ${repo.fullName} não descreve a stack.` : null,
      repo,
    );
    add(
      "project_profile.lint_command",
      blank(profile.lintCommand) ? `O perfil de ${repo.fullName} não tem comando de lint.` : null,
      repo,
    );
    add(
      "project_profile.build_command",
      blank(profile.buildCommand) ? `O perfil de ${repo.fullName} não tem comando de build.` : null,
      repo,
    );
  }
  if (snapshot.project) {
    const missing = snapshot.project.missingConventions;
    add(
      "project_profile.conventions",
      missing.length === 0 ? null : `O perfil do projeto não define: ${missing.join(", ")}.`,
    );
  }

  // ── Regras e conhecimento ──
  add(
    "rules.active",
    snapshot.rules.activeCount > 0 ? null : "Nenhuma regra ativa vale para este escopo.",
  );
  if (snapshot.rules.conflicts.length === 0) add("rules.conflicts", null);
  for (const conflict of snapshot.rules.conflicts) {
    add(
      "rules.conflicts",
      `Há regras em conflito: "${conflict.aTitle}" (versão ${conflict.aVersion}) e "${conflict.bTitle}" (versão ${conflict.bVersion}).`,
    );
  }
  add(
    "knowledge.ingestion",
    snapshot.failedDocuments === 0
      ? null
      : `${snapshot.failedDocuments} documento(s) da base de conhecimento com falha na indexação.`,
  );

  // ── Templates de tarefa ──
  add(
    "issue_templates.types",
    snapshot.templates.missingTypes.length === 0
      ? null
      : `Não há template de tarefa para: ${snapshot.templates.missingTypes.map((type) => ISSUE_TYPE_LABELS[type]).join(", ")}.`,
  );
  add(
    "issue_templates.definition_of_ready",
    snapshot.definitionOfReadyCount > 0 || snapshot.templates.hasRequiredField
      ? null
      : "A Definition of Ready não está configurada.",
  );

  return sortHealthChecks(checks);
}

/** Item bloqueante pendente. */
export const isBlockingPending = (check: Pick<HealthCheckResult, "blocking" | "status">) =>
  check.blocking && check.status !== "ok";

/** Bloqueantes pendentes primeiro; depois, a prioridade. A ordem de entrada desempata (ordenação estável). */
export function sortHealthChecks<
  T extends Pick<HealthCheckResult, "blocking" | "status" | "priority">,
>(checks: readonly T[]): T[] {
  return [...checks].sort(
    (a, b) =>
      Number(isBlockingPending(b)) - Number(isBlockingPending(a)) || a.priority - b.priority,
  );
}

export const hasBlockingPending = (
  checks: ReadonlyArray<Pick<HealthCheckResult, "blocking" | "status">>,
): boolean => checks.some(isBlockingPending);
