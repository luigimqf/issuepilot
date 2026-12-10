// Catálogo das checagens de saúde da configuração que o servidor calcula (RF-012; spec 008). A ordem é a
// prioridade (menor = resolver primeiro) e segue `HEALTH_CHECK_ORDER` de `packages/contracts`, que também
// lista as checagens locais do plugin; `catalog-parity.test.ts` da API confere que as duas listas combinam.
// Textos de specs/features/008-saude-configuracao/spec.md › Textos das checagens.

export const HEALTH_GROUPS = [
  "auth_and_link",
  "integrations",
  "claude_md",
  "project_profile",
  "rules_and_knowledge",
  "issue_templates",
  "plugin_environment",
] as const;
export type HealthGroup = (typeof HEALTH_GROUPS)[number];

export const HEALTH_GROUP_LABELS: Readonly<Record<HealthGroup, string>> = {
  auth_and_link: "Autenticação e vínculo",
  integrations: "Integrações",
  claude_md: "CLAUDE.md do projeto",
  project_profile: "Perfil do projeto",
  rules_and_knowledge: "Regras e conhecimento",
  issue_templates: "Templates de tarefa",
  plugin_environment: "Ambiente do plugin",
};

/** Ordem geral das checagens: as do servidor e as locais do plugin (que o servidor não calcula). */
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

/** Checagens que só o plugin faz (dependem da máquina do dev). */
export const LOCAL_HEALTH_CHECK_KEYS = [
  "auth.logged_in",
  "auth.tenant_active",
  "auth.repository_linked",
  "plugin.mcp_server",
  "claude_md.local_matches",
  "project_profile.commands_executable",
] as const satisfies readonly HealthCheckKey[];

export type ServerHealthCheckKey = Exclude<
  HealthCheckKey,
  (typeof LOCAL_HEALTH_CHECK_KEYS)[number]
>;

/** Tela do console que resolve o item (caminho; o serviço monta o endereço com `APP_URL`). */
export type HealthResolveScreen =
  | "integrations"
  | "status_mappings"
  | "projects"
  | "rules"
  | "knowledge"
  | "issue_templates"
  | "company_profile";

export const HEALTH_RESOLVE_PATHS: Readonly<Record<HealthResolveScreen, string>> = {
  integrations: "/integracoes",
  status_mappings: "/mapeamento-de-status",
  projects: "/projetos",
  rules: "/regras",
  knowledge: "/base-de-conhecimento",
  issue_templates: "/templates-de-tarefa",
  company_profile: "/perfil-da-empresa",
};

export interface HealthCheckDefinition {
  key: ServerHealthCheckKey;
  group: HealthGroup;
  /** Nome do item, mostrado também quando está ok. */
  title: string;
  /** Bloqueante pendente aparece como "faltando" e impede `spec` e `dev`; os demais são avisos. */
  blocking: boolean;
  /** O que fazer, em linguagem de negócio. */
  nextStep: string;
  resolve: HealthResolveScreen | null;
}

/** Checagens do servidor, na ordem de `HEALTH_CHECK_ORDER`. */
export const HEALTH_CHECK_CATALOG: readonly HealthCheckDefinition[] = [
  {
    key: "plugin.version",
    group: "plugin_environment",
    title: "Versão do plugin",
    blocking: true,
    nextStep: "Atualize o plugin no Claude Code e rode /issue-pilot:doc de novo.",
    resolve: null,
  },
  {
    key: "integrations.issue_tracker_connected",
    group: "integrations",
    title: "Jira conectado",
    blocking: true,
    nextStep: "Conecte o Jira em Integrações.",
    resolve: "integrations",
  },
  {
    key: "integrations.git_connected",
    group: "integrations",
    title: "GitHub conectado",
    blocking: true,
    nextStep: "Conecte o GitHub em Integrações.",
    resolve: "integrations",
  },
  {
    key: "integrations.issue_tracker_credentials",
    group: "integrations",
    title: "Acesso ao Jira",
    blocking: false,
    nextStep: "Reconecte o Jira em Integrações.",
    resolve: "integrations",
  },
  {
    key: "integrations.git_credentials",
    group: "integrations",
    title: "Acesso ao GitHub",
    blocking: false,
    nextStep: "Reconecte o GitHub em Integrações.",
    resolve: "integrations",
  },
  {
    key: "integrations.issue_tracker_scopes",
    group: "integrations",
    title: "Permissões do Jira",
    blocking: false,
    nextStep: "Reconecte o Jira em Integrações e aceite todas as permissões.",
    resolve: "integrations",
  },
  {
    key: "integrations.git_scopes",
    group: "integrations",
    title: "Permissões do GitHub",
    blocking: false,
    nextStep: "Revise as permissões do app no GitHub e teste a conexão em Integrações.",
    resolve: "integrations",
  },
  {
    // Jira conectado e projeto com chave, mas sem webhook registrado (o registro falhou ou o Jira recusou):
    // mudanças feitas direto no Jira não chegam.
    key: "integrations.issue_tracker_webhook",
    group: "integrations",
    title: "Avisos do Jira",
    blocking: false,
    nextStep:
      "Salve de novo a chave do Jira de um projeto em Projetos. Se o aviso continuar, reconecte o Jira em Integrações.",
    resolve: "projects",
  },
  {
    key: "integrations.status_mapping",
    group: "integrations",
    title: "Mapeamento de status",
    blocking: false,
    nextStep: "Complete o mapeamento em Mapeamento de status.",
    resolve: "status_mappings",
  },
  {
    // Feature 009: status mapeado que o Jira não tem mais (a sincronização de alguma tarefa falhou por isso).
    key: "integrations.status_sync",
    group: "integrations",
    title: "Status do Jira em dia",
    blocking: false,
    nextStep: "Atualize o mapeamento em Mapeamento de status.",
    resolve: "status_mappings",
  },
  {
    key: "claude_md.present",
    group: "claude_md",
    title: "CLAUDE.md presente",
    blocking: true,
    nextStep:
      "Crie o CLAUDE.md (o /issue-pilot:doc gera um rascunho), faça o commit e o push no branch padrão.",
    resolve: "projects",
  },
  {
    key: "claude_md.sections",
    group: "claude_md",
    title: "Seções do CLAUDE.md",
    blocking: true,
    nextStep: "Acrescente as seções que faltam e faça o push no branch padrão.",
    resolve: "projects",
  },
  {
    key: "claude_md.rule_conflicts",
    group: "claude_md",
    title: "CLAUDE.md e regras",
    blocking: false,
    nextStep: "Ajuste o CLAUDE.md ou a regra, em Regras.",
    resolve: "rules",
  },
  {
    key: "project_profile.test_command",
    group: "project_profile",
    title: "Comando de teste",
    blocking: true,
    nextStep: "Informe o comando de teste no perfil do projeto, em Projetos.",
    resolve: "projects",
  },
  {
    key: "project_profile.stack",
    group: "project_profile",
    title: "Stack",
    blocking: false,
    nextStep: "Preencha a stack no perfil do projeto, em Projetos.",
    resolve: "projects",
  },
  {
    key: "project_profile.lint_command",
    group: "project_profile",
    title: "Comando de lint",
    blocking: false,
    nextStep: "Informe o comando de lint no perfil do projeto, em Projetos.",
    resolve: "projects",
  },
  {
    key: "project_profile.build_command",
    group: "project_profile",
    title: "Comando de build",
    blocking: false,
    nextStep: "Informe o comando de build no perfil do projeto, em Projetos.",
    resolve: "projects",
  },
  {
    key: "project_profile.conventions",
    group: "project_profile",
    title: "Convenções de branch, commit e PR",
    blocking: false,
    nextStep: "Preencha as convenções no perfil do projeto, em Projetos.",
    resolve: "projects",
  },
  {
    key: "rules.active",
    group: "rules_and_knowledge",
    title: "Regras ativas",
    blocking: false,
    nextStep: "Cadastre as regras da empresa em Regras.",
    resolve: "rules",
  },
  {
    key: "rules.conflicts",
    group: "rules_and_knowledge",
    title: "Regras sem conflito",
    blocking: false,
    nextStep: "Revise as duas regras em Regras.",
    resolve: "rules",
  },
  {
    key: "knowledge.ingestion",
    group: "rules_and_knowledge",
    title: "Documentos indexados",
    blocking: false,
    nextStep: "Abra a Base de conhecimento, veja o motivo e envie uma nova versão.",
    resolve: "knowledge",
  },
  {
    key: "issue_templates.types",
    group: "issue_templates",
    title: "Templates por tipo",
    blocking: false,
    nextStep: "Crie os templates que faltam em Templates de tarefa.",
    resolve: "issue_templates",
  },
  {
    key: "issue_templates.definition_of_ready",
    group: "issue_templates",
    title: "Definition of Ready",
    blocking: false,
    nextStep:
      "Defina os critérios no Perfil da empresa ou marque campos obrigatórios nos templates.",
    resolve: "company_profile",
  },
];

/** Prioridade pela posição na ordem geral (menor = resolver primeiro). */
export function healthCheckPriority(key: HealthCheckKey): number {
  return (HEALTH_CHECK_ORDER.indexOf(key) + 1) * 10;
}

/** "Há pendências bloqueantes…": mensagem do 422 CONFIG_INCOMPLETE e do CLI. */
export const CONFIG_INCOMPLETE_MESSAGE =
  "Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver.";
