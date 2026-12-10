import { z } from "zod";

// Saúde da configuração (feature 008) espelhando contracts/openapi.yaml. O serviço `config-health` da API
// calcula os itens; o MCP server soma as checagens locais. Textos de specs/features/008-saude-configuracao/spec.md.

export const HEALTH_GROUPS = [
  "auth_and_link",
  "integrations",
  "claude_md",
  "project_profile",
  "rules_and_knowledge",
  "issue_templates",
  "plugin_environment",
] as const;
export const healthGroupSchema = z.enum(HEALTH_GROUPS);
export type HealthGroup = z.infer<typeof healthGroupSchema>;

export const HEALTH_GROUP_LABELS: Readonly<Record<HealthGroup, string>> = {
  auth_and_link: "Autenticação e vínculo",
  integrations: "Integrações",
  claude_md: "CLAUDE.md do projeto",
  project_profile: "Perfil do projeto",
  rules_and_knowledge: "Regras e conhecimento",
  issue_templates: "Templates de tarefa",
  plugin_environment: "Ambiente do plugin",
};

export const HEALTH_STATUSES = ["ok", "warning", "missing"] as const;
export const healthStatusSchema = z.enum(HEALTH_STATUSES);
export type HealthStatus = z.infer<typeof healthStatusSchema>;

export const HEALTH_STATUS_LABELS: Readonly<Record<HealthStatus, string>> = {
  ok: "ok",
  warning: "aviso",
  missing: "faltando",
};

export const healthCheckSchema = z.object({
  key: z.string(),
  group: healthGroupSchema,
  title: z.string(),
  status: healthStatusSchema,
  blocking: z.boolean(),
  priority: z.int(),
  message: z.string(),
  nextStep: z.string().nullable().optional(),
  resolveUrl: z.url().nullable().optional(),
  repositoryId: z.uuid().nullable().optional(),
  repositoryFullName: z.string().nullable().optional(),
});
export type HealthCheck = z.infer<typeof healthCheckSchema>;

export const healthReportSchema = z.object({
  blocking: z.boolean(),
  checks: z.array(healthCheckSchema),
});
export type HealthReport = z.infer<typeof healthReportSchema>;

/** Query de GET /config-health. `repositoryId` (plugin) e `projectId` (console) não vão juntos. */
export const configHealthQuerySchema = z
  .object({
    repositoryId: z.uuid().optional(),
    projectId: z.uuid().optional(),
    pluginVersion: z.string().min(1).max(32).optional(),
  })
  .refine((query) => !(query.repositoryId && query.projectId), {
    message: "Informe repositoryId ou projectId, não os dois.",
    path: ["projectId"],
  });
export type ConfigHealthQuery = z.infer<typeof configHealthQuerySchema>;

/** Resposta 422 CONFIG_INCOMPLETE (components.responses.ConfigIncomplete). */
export const configIncompleteSchema = z.object({
  code: z.enum(["CONFIG_INCOMPLETE"]),
  message: z.string(),
  checks: z.array(healthCheckSchema),
});
export type ConfigIncompleteBody = z.infer<typeof configIncompleteSchema>;

/** Seções obrigatórias do `CLAUDE.md` (D11), na ordem do template do plugin. */
export const CLAUDE_MD_REQUIRED_SECTIONS = [
  "Arquitetura e pastas",
  "Padrões de código e nomenclatura",
  "Bibliotecas aprovadas e proibidas",
  "Como rodar testes, lint e build",
  "Convenções de branch, commit e PR",
  "Exemplos de referência",
] as const;

/**
 * Todas as checagens, na ordem de prioridade (as do servidor e as locais do plugin). O catálogo do servidor
 * fica em `packages/domain`; a paridade é conferida em `apps/api/tests/catalog-parity.test.ts`.
 */
export const HEALTH_CHECK_ORDER = [
  "auth.logged_in",
  "auth.tenant_active",
  "auth.repository_linked",
  "plugin.version",
  "plugin.mcp_server",
  "integrations.issue_tracker_connected",
  "integrations.git_connected",
  "integrations.issue_tracker_credentials",
  "integrations.git_credentials",
  "integrations.issue_tracker_scopes",
  "integrations.git_scopes",
  "integrations.issue_tracker_webhook",
  "integrations.status_mapping",
  "integrations.status_sync",
  "claude_md.present",
  "claude_md.sections",
  "claude_md.rule_conflicts",
  "claude_md.local_matches",
  "project_profile.test_command",
  "project_profile.stack",
  "project_profile.lint_command",
  "project_profile.build_command",
  "project_profile.conventions",
  "project_profile.commands_executable",
  "rules.active",
  "rules.conflicts",
  "knowledge.ingestion",
  "issue_templates.types",
  "issue_templates.definition_of_ready",
] as const;
export type HealthCheckKey = (typeof HEALTH_CHECK_ORDER)[number];

/** Prioridade pela posição na ordem geral (menor = resolver primeiro). */
export function healthCheckPriority(key: HealthCheckKey): number {
  return (HEALTH_CHECK_ORDER.indexOf(key) + 1) * 10;
}

export interface LocalHealthCheckDefinition {
  key: HealthCheckKey;
  group: HealthGroup;
  title: string;
  blocking: boolean;
}

/** Checagens que só o plugin faz (dependem da máquina do dev); o MCP server as soma ao relatório da API. */
export const LOCAL_HEALTH_CHECKS = {
  loggedIn: { key: "auth.logged_in", group: "auth_and_link", title: "Login", blocking: true },
  tenantActive: {
    key: "auth.tenant_active",
    group: "auth_and_link",
    title: "Empresa ativa",
    blocking: true,
  },
  repositoryLinked: {
    key: "auth.repository_linked",
    group: "auth_and_link",
    title: "Repositório vinculado",
    blocking: true,
  },
  mcpServer: {
    key: "plugin.mcp_server",
    group: "plugin_environment",
    title: "MCP server",
    blocking: false,
  },
  claudeMdLocal: {
    key: "claude_md.local_matches",
    group: "claude_md",
    title: "CLAUDE.md local",
    blocking: false,
  },
  commandsExecutable: {
    key: "project_profile.commands_executable",
    group: "project_profile",
    title: "Comandos do perfil",
    blocking: false,
  },
} as const satisfies Record<string, LocalHealthCheckDefinition>;

/** Nome de cada comando do perfil nos textos do CLI. */
export const PROFILE_COMMAND_LABELS = {
  testCommand: "teste",
  lintCommand: "lint",
  typecheckCommand: "typecheck",
  buildCommand: "build",
} as const;

/** Textos fixos do `/issue-pilot:doc` e do bloqueio de `spec`/`dev`. */
export const CONFIG_HEALTH_MESSAGES = {
  allReady: "Tudo pronto. Rode /issue-pilot:list para ver suas tarefas.",
  blocking:
    "Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver.",
  draftOffer: "Este repositório não tem CLAUDE.md. Quer que eu gere um rascunho a partir do código?",
  draftCreated: "Rascunho criado em CLAUDE.md. Peça ao Tech Lead para revisar e fazer o commit.",
  draftExists: "Já existe um CLAUDE.md nesta pasta. Nada foi alterado.",
  draftMissingSections: (sections: string) =>
    `O rascunho não tem todas as seções obrigatórias: faltam ${sections}. Nada foi gravado.`,
  draftNotARepository: "Esta pasta não é um repositório Git. Nada foi gravado.",
  repositoryNotLinked: "Este repositório não está vinculado a nenhum projeto.",
  repositoryNotLinkedNextStep:
    "Peça a um Tech Lead ou Admin para vinculá-lo no console, em Projetos.",
  localClaudeMdDiffers: "O CLAUDE.md desta pasta é diferente do validado no branch padrão.",
  localClaudeMdDiffersNextStep:
    "Faça o commit e o push do CLAUDE.md, ou descarte a mudança local.",
  localClaudeMdTooLarge:
    "O CLAUDE.md desta pasta tem mais de 200 mil caracteres e não pôde ser comparado com o validado.",
  localClaudeMdTooLargeNextStep: "Reduza o CLAUDE.md para menos de 200 mil caracteres.",
  commandNotExecutable: (command: string, executable: string) =>
    `O comando de ${command} não pôde ser executado: ${executable} não encontrado.`,
  commandNotExecutableNextStep: (executable: string) =>
    `Instale ${executable} nesta máquina ou corrija o comando no perfil do projeto.`,
  reportHeading: (project: string, repository: string) =>
    `Saúde da configuração — ${project} (${repository})`,
  reportHeadingUnlinked: "Saúde da configuração",
  nextStep: (text: string) => `Próximo passo: ${text}`,
  blockingTag: "(bloqueante)",
} as const;
