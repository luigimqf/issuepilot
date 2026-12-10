import { z } from "zod";

// Schemas de integrações e mapeamento de status (feature 002) espelhando contracts/openapi.yaml.
// Mensagens customizadas são os textos da spec (specs/features/002-integracoes/spec.md).

export const INTEGRATION_MESSAGES = {
  invalidMapping: "Escolha um status ou informe ao menos uma label.",
  invalidLabel: "Label inválida: sem espaços e com até 100 caracteres.",
  tooManyLabels: "No máximo 20 labels por estado.",
  duplicateState: "Estado repetido.",
  incompleteTenantMapping: "O mapeamento padrão precisa ter os 12 estados.",
  jiraNotConnected: "Conecte o Jira para escolher os status.",
  unknownJiraStatus: "Status não encontrado no Jira.",
} as const;

/** Limites do mapeamento (contracts/openapi.yaml › StatusMapping). */
export const STATUS_MAPPING_MAX_LABELS = 20;
export const STATUS_MAPPING_LABEL_MAX_LENGTH = 100;

export const ISSUE_STATES = [
  "needs_info",
  "ready",
  "spec_generating",
  "spec_review",
  "spec_approved",
  "implementing",
  "quality_check",
  "impl_review",
  "pr_draft",
  "in_code_review",
  "done",
  "escalated",
] as const;
export const issueStateSchema = z.enum(ISSUE_STATES);
export type IssueState = z.infer<typeof issueStateSchema>;

export const INTEGRATION_KINDS = ["issue_tracker", "git"] as const;
export const integrationKindSchema = z.enum(INTEGRATION_KINDS);
export type IntegrationKind = z.infer<typeof integrationKindSchema>;

export const INTEGRATION_PROVIDERS = ["jira", "github"] as const;
export const integrationProviderSchema = z.enum(INTEGRATION_PROVIDERS);
export type IntegrationProvider = z.infer<typeof integrationProviderSchema>;

export const INTEGRATION_STATUSES = ["connected", "error", "disconnected"] as const;

// ── Integration ──

export const integrationSchema = z.object({
  id: z.uuid(),
  kind: integrationKindSchema,
  provider: integrationProviderSchema,
  status: z.enum(INTEGRATION_STATUSES),
  externalAccount: z.string(),
  grantedScopes: z.array(z.string()),
  missingScopes: z.array(z.string()).optional(),
  lastTestedAt: z.iso.datetime().nullable().optional(),
  lastTestError: z.string().nullable().optional(),
  connectedAt: z.iso.datetime().optional(),
  connectedBy: z.object({ id: z.uuid(), name: z.string() }).optional(),
});
export type Integration = z.infer<typeof integrationSchema>;

export const integrationListSchema = z.object({ data: z.array(integrationSchema).optional() });

export const oauthStartResponseSchema = z.object({ authorizeUrl: z.url(), stateBinding: z.string() });
export type OAuthStartResponse = z.infer<typeof oauthStartResponseSchema>;

/**
 * Cookie que liga o `state` ao navegador de quem iniciou (spec 002 › Decisões, segunda revisão): guarda o
 * `stateBinding` (SHA-256 do `state` em base64url), com `Path` no callback de cada fornecedor.
 */
export const OAUTH_BINDING_COOKIE = "ip_oauth_binding";

/** Validade do cookie, igual à do `state` (10 minutos). */
export const OAUTH_BINDING_MAX_AGE_SECONDS = 600;

/**
 * `Path` do cookie: só o callback do fornecedor (Jira e GitHub iniciados em abas diferentes não se
 * sobrescrevem). Sai do `API_URL`, que o console e a API conhecem.
 */
export const oauthBindingCookiePath = (apiUrl: string, provider: IntegrationProvider): string =>
  `${new URL(apiUrl).pathname.replace(/\/+$/, "")}/integrations/${provider}/oauth/callback`;

export const SETUP_ACTIONS = ["install", "update", "request"] as const;

/** Query do callback (security: []): tudo chega como string e nada é confiável antes de conferir o state. */
export const oauthCallbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string(),
  installation_id: z.string().optional(),
  setup_action: z.enum(SETUP_ACTIONS).optional(),
  error: z.string().optional(),
});
export type OAuthCallbackQuery = z.infer<typeof oauthCallbackQuerySchema>;

/** Resultado que o callback devolve ao console em `?resultado=`. */
export const OAUTH_RESULTS = [
  "conectado",
  "cancelado",
  "escopos",
  "instalacao_em_uso",
  "pedido_enviado",
  "varios_sites",
  "outro_site",
  "site_trocado",
  "erro",
] as const;
export type OAuthResult = (typeof OAUTH_RESULTS)[number];

// ── Status do issue tracker ──

export const issueTrackerStatusSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  /** Projeto do Jira dono do status; ausente em status do site. */
  projectKey: z.string().optional(),
  projectName: z.string().optional(),
});
export type IssueTrackerStatus = z.infer<typeof issueTrackerStatusSchema>;

export const issueTrackerStatusListSchema = z.object({ data: z.array(issueTrackerStatusSchema).optional() });

export const issueTrackerStatusesQuerySchema = z.object({ projectKey: z.string().trim().min(1).optional() });

// ── StatusMapping ──

export const STATUS_MAPPING_SOURCES = ["tenant", "project"] as const;

export const statusMappingSchema = z.object({
  state: issueStateSchema,
  externalStatus: z.string().nullable().optional(),
  externalStatusName: z.string().nullable().optional(),
  labels: z
    .array(z.string().max(STATUS_MAPPING_LABEL_MAX_LENGTH, INTEGRATION_MESSAGES.invalidLabel))
    .max(STATUS_MAPPING_MAX_LABELS, INTEGRATION_MESSAGES.tooManyLabels),
  source: z.enum(STATUS_MAPPING_SOURCES).optional(),
});
export type StatusMapping = z.infer<typeof statusMappingSchema>;

export const statusMappingListSchema = z.object({ data: z.array(statusMappingSchema).optional() });

export const statusMappingsQuerySchema = z.object({ projectId: z.uuid().optional() });

export const statusMappingsPutSchema = z.object({
  projectId: z.uuid().nullable().optional(),
  mappings: z.array(statusMappingSchema).max(ISSUE_STATES.length),
});
export type StatusMappingsPut = z.infer<typeof statusMappingsPutSchema>;

/**
 * Validação de entrada do PUT na borda, com as mensagens da spec: estado sem repetição, "status ou
 * label" e, no padrão do tenant (sem projectId), os 12 estados. O domínio (packages/domain) repete as
 * regras de negócio antes de gravar.
 */
export const statusMappingsPutInputSchema = statusMappingsPutSchema.superRefine((value, ctx) => {
  const seen = new Set<string>();
  value.mappings.forEach((mapping, index) => {
    if (seen.has(mapping.state)) {
      ctx.addIssue({
        code: "custom",
        path: ["mappings", index, "state"],
        message: INTEGRATION_MESSAGES.duplicateState,
      });
    }
    seen.add(mapping.state);
    const hasStatus = (mapping.externalStatus ?? "").trim() !== "";
    const hasLabel = mapping.labels.some((label) => label.trim() !== "");
    if (!hasStatus && !hasLabel) {
      ctx.addIssue({ code: "custom", path: ["mappings", index], message: INTEGRATION_MESSAGES.invalidMapping });
    }
  });
  if (!value.projectId && ISSUE_STATES.some((state) => !seen.has(state))) {
    ctx.addIssue({
      code: "custom",
      path: ["mappings"],
      message: INTEGRATION_MESSAGES.incompleteTenantMapping,
    });
  }
});
