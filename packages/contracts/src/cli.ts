import { z } from "zod";
import { tenantSchema, userSchema } from "./identity.js";

// Device flow e tokens de CLI (feature 007) espelhando contracts/openapi.yaml.
// Mensagens são os textos da spec (specs/features/007-login-cli-mcp/spec.md).

export const CLI_MESSAGES = {
  invalidUserCode: "Código inválido ou expirado.",
  alreadyApproved: "Este código já foi confirmado.",
  tenantNotAllowed: "Você não pode conectar este terminal a essa empresa.",
  consoleSessionOnly: "Esta ação só pode ser feita no console.",
  authorizationPending: "Aguardando a confirmação no console.",
  slowDown: "Consulta feita antes do intervalo. Aguarde alguns segundos.",
  expiredDeviceCode: "O código expirou. Rode /issue-pilot:login de novo.",
  tokenRevoked: "Sua sessão foi encerrada. Rode /issue-pilot:login.",
  tokenExpired: "Sua sessão expirou. Rode /issue-pilot:login.",
  invalidToken: "Você não está conectado. Rode /issue-pilot:login.",
  invalidAgent: "Agente desconhecido no header X-Issue-Pilot-Agent.",
  invalidRemoteUrl: "Informe o endereço de um repositório Git.",
  repositoryNotLinked: "Este repositório não está vinculado a nenhum projeto.",
} as const;

/** Prefixo do token de CLI (`bearerAuth` no contrato): distingue-o da sessão do console. */
export const CLI_TOKEN_PREFIX = "ipcli_";

export const USER_CODE_PATTERN = "^[A-Z0-9]{4}-[A-Z0-9]{4}$";
export const userCodeSchema = z.string().regex(new RegExp(USER_CODE_PATTERN));

/** Subagentes do plugin (specs/glossario.md › Agente): valores de `X-Issue-Pilot-Agent` (AgentHeader). */
export const AGENT_NAMES = [
  "spec-writer",
  "rule-guardian",
  "implementer",
  "test-runner",
  "code-reviewer",
  "security-auditor",
  "acceptance-verifier",
  "pr-writer",
] as const;
export const agentNameSchema = z.enum(AGENT_NAMES);
export type AgentName = z.infer<typeof agentNameSchema>;
export const AGENT_HEADER = "x-issue-pilot-agent";

/** Motivo gravado em `cli_token.revoked`. */
export const CLI_TOKEN_REVOKE_REASONS = ["self", "admin", "user_deactivated"] as const;
export type CliTokenRevokeReason = (typeof CLI_TOKEN_REVOKE_REASONS)[number];

/** Corpo de POST /cli/device-authorizations. */
export const deviceAuthorizationInputSchema = z.object({
  clientLabel: z.string().min(1).max(120),
  pluginVersion: z.string().min(1).max(32),
});
export type DeviceAuthorizationInput = z.infer<typeof deviceAuthorizationInputSchema>;

export const deviceAuthorizationSchema = z.object({
  deviceCode: z.string(),
  userCode: z.string(),
  verificationUri: z.url(),
  verificationUriComplete: z.url().optional(),
  expiresIn: z.int(),
  interval: z.int(),
});
export type DeviceAuthorization = z.infer<typeof deviceAuthorizationSchema>;

export const deviceAuthorizationPreviewSchema = z.object({
  userCode: z.string(),
  clientLabel: z.string(),
  pluginVersion: z.string(),
  expiresAt: z.iso.datetime(),
  tenants: z
    .array(z.object({ id: z.uuid(), name: z.string(), current: z.boolean() }))
    .min(1),
});
export type DeviceAuthorizationPreview = z.infer<typeof deviceAuthorizationPreviewSchema>;

/** Corpo (opcional) de POST /cli/device-authorizations/{userCode}/approve. */
export const deviceApprovalInputSchema = z.object({
  tenantId: z.uuid().optional(),
});
export type DeviceApprovalInput = z.infer<typeof deviceApprovalInputSchema>;

/** Corpo de POST /cli/tokens. */
export const deviceCodeExchangeInputSchema = z.object({
  deviceCode: z.string().min(1).max(128),
});
export type DeviceCodeExchangeInput = z.infer<typeof deviceCodeExchangeInputSchema>;

const cliTokenShape = {
  id: z.uuid(),
  label: z.string(),
  pluginVersion: z.string().nullable().optional(),
  lastUsedAt: z.iso.datetime().nullable().optional(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable().optional(),
};

export const cliTokenSchema = z.object(cliTokenShape);
export type CliToken = z.infer<typeof cliTokenSchema>;

export const cliTokenIssuedSchema = z.object({
  ...cliTokenShape,
  token: z.string(),
  tenant: tenantSchema,
  user: userSchema,
});
export type CliTokenIssued = z.infer<typeof cliTokenIssuedSchema>;

/** Query de GET /cli/tokens. */
export const cliTokenListQuerySchema = z.object({
  userId: z.uuid().optional(),
});
export type CliTokenListQuery = z.infer<typeof cliTokenListQuerySchema>;

export const cliTokenListSchema = z.object({
  data: z.array(cliTokenSchema).optional(),
});
export type CliTokenList = z.infer<typeof cliTokenListSchema>;
