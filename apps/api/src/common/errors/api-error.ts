import type { ApiErrorBody, ErrorCode } from "@issue-pilot/contracts";

/** Erro de API no formato `Error` do contrato. A mensagem é em pt-BR, pronta para exibir. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: ApiErrorBody["details"],
  ) {
    super(message);
    this.name = "ApiError";
  }

  toBody(): ApiErrorBody {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }

  static validation(message: string, details?: ApiErrorBody["details"]) {
    return new ApiError(400, "VALIDATION_ERROR", message, details);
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
