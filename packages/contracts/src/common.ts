import { z } from "zod";

/** Error (contracts/openapi.yaml › components.schemas.Error): mensagem em pt-BR pronta para exibir. */
export const errorSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z
    .array(
      z.object({
        field: z.string().optional(),
        message: z.string().optional(),
      }),
    )
    .optional(),
});

export type ApiErrorBody = z.infer<typeof errorSchema>;

/** Códigos de erro usados pela API (descrição de Error.code no contrato). */
export const ERROR_CODES = [
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NO_TENANT",
  "NOT_FOUND",
  "CONFLICT",
  "INVALID_TRANSITION",
  "STALE_SPEC_VERSION",
  "LAST_TENANT_ADMIN",
  "INVITATION_EXPIRED",
  "RULE_CONFLICT",
  "CONFIG_INCOMPLETE",
  "INTEGRATION_UNAVAILABLE",
  "SERVICE_UNAVAILABLE",
  "AUTHORIZATION_PENDING",
  "SLOW_DOWN",
  "EXPIRED_TOKEN",
  "UNSUPPORTED_MEDIA_TYPE",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "TOKEN_REVOKED",
  "TOKEN_EXPIRED",
  "TENANT_SUSPENDED",
  "INTERNAL_ERROR",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const pageMetaSchema = z.object({
  page: z.int(),
  pageSize: z.int(),
  total: z.int(),
});

export type PageMeta = z.infer<typeof pageMetaSchema>;

/** Parâmetros de paginação (components.parameters Page e PageSize). */
export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type PageQuery = z.infer<typeof pageQuerySchema>;
