import {
  CONFIG_HEALTH_MESSAGES,
  type ApiErrorBody,
  type ErrorCode,
  type HealthCheck,
} from "@issue-pilot/contracts";

/** Erro de API no formato `Error` do contrato. A mensagem é em pt-BR, pronta para exibir. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: ApiErrorBody["details"],
    /** Headers da resposta (ex. `Retry-After` no 429). */
    readonly headers?: Record<string, string>,
    /** Campos a mais no corpo (ex. `checks` no 422 CONFIG_INCOMPLETE). */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }

  toBody(): ApiErrorBody {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
      ...this.extra,
    };
  }

  /** 400; `code` muda nas respostas do device flow (AUTHORIZATION_PENDING, SLOW_DOWN, EXPIRED_TOKEN). */
  static validation(
    message: string,
    details?: ApiErrorBody["details"],
    code: ErrorCode = "VALIDATION_ERROR",
  ) {
    return new ApiError(400, code, message, details);
  }

  static unauthorized(message = "Faça login para continuar.") {
    return new ApiError(401, "UNAUTHORIZED", message);
  }

  static forbidden(message = "Você não tem permissão para esta ação.") {
    return new ApiError(403, "FORBIDDEN", message);
  }

  static noTenant() {
    return new ApiError(403, "NO_TENANT", "Você ainda não foi convidado para nenhuma empresa.");
  }

  /** 401 com token de CLI revogado ou vencido (o MCP server escolhe o texto pelo código). */
  static cliToken(code: "TOKEN_REVOKED" | "TOKEN_EXPIRED", message: string) {
    return new ApiError(401, code, message);
  }

  static tenantSuspended() {
    return new ApiError(
      403,
      "TENANT_SUSPENDED",
      "O acesso desta empresa está suspenso. Fale com o suporte do issue-pilot.",
    );
  }

  static tooManyRequests(
    retryAfterSeconds: number,
    message = "Muitas requisições. Tente de novo em instantes.",
  ) {
    return new ApiError(429, "RATE_LIMITED", message, undefined, {
      "Retry-After": String(retryAfterSeconds),
    });
  }

  static serviceUnavailable(
    message = "Serviço indisponível no momento. Tente de novo em instantes.",
  ) {
    return new ApiError(503, "SERVICE_UNAVAILABLE", message);
  }

  /** 422: pendência bloqueante na saúde da configuração (feature 008); `checks` traz os itens. */
  static configIncomplete(checks: HealthCheck[]) {
    return new ApiError(
      422,
      "CONFIG_INCOMPLETE",
      CONFIG_HEALTH_MESSAGES.blocking,
      undefined,
      undefined,
      { checks },
    );
  }

  static notFound(message = "Não encontrado.") {
    return new ApiError(404, "NOT_FOUND", message);
  }

  static conflict(message: string, code: ErrorCode = "CONFLICT") {
    return new ApiError(409, code, message);
  }

  static invitationExpired() {
    return new ApiError(
      410,
      "INVITATION_EXPIRED",
      "Este convite expirou. Peça um novo ao administrador.",
    );
  }
}
