import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from "@nestjs/common";
import type { ApiErrorBody, ErrorCode } from "@issue-pilot/contracts";
import { DomainError } from "@issue-pilot/domain";
import { ApiError } from "./api-error.js";

const DOMAIN_STATUS: Record<DomainError["code"], number> = {
  LAST_TENANT_ADMIN: 409,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  INVITATION_EXPIRED: 410,
};

const HTTP_CODES: Record<number, { code: ErrorCode; message: string }> = {
  400: { code: "VALIDATION_ERROR", message: "Requisição inválida." },
  401: { code: "UNAUTHORIZED", message: "Faça login para continuar." },
  403: { code: "FORBIDDEN", message: "Você não tem permissão para esta ação." },
  404: { code: "NOT_FOUND", message: "Não encontrado." },
  413: { code: "PAYLOAD_TOO_LARGE", message: "Conteúdo acima do limite." },
  415: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Formato não suportado." },
  429: { code: "RATE_LIMITED", message: "Muitas requisições. Tente de novo em instantes." },
};

/** Toda resposta de erro da API sai no formato `Error` do contrato (code + message em pt-BR). */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger("ErrorFilter");

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status(code: number): { json(body: unknown): void };
      setHeader?(name: string, value: string): void;
    }>();
    const [status, body] = this.toError(exception);
    if (exception instanceof ApiError && exception.headers) {
      for (const [name, value] of Object.entries(exception.headers)) {
        response.setHeader?.(name, value);
      }
    }
    response.status(status).json(body);
  }

  private toError(exception: unknown): [number, ApiErrorBody] {
    if (exception instanceof ApiError) return [exception.status, exception.toBody()];
    if (exception instanceof DomainError) {
      return [DOMAIN_STATUS[exception.code], { code: exception.code, message: exception.message }];
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const known = HTTP_CODES[status];
      if (known) return [status, known];
    }
    this.logger.error(describeForLog(exception));
    return [
      500,
      { code: "INTERNAL_ERROR", message: "Erro inesperado. Tente de novo em instantes." },
    ];
  }
}

/**
 * Descrição segura para log: tipo, código do Postgres (se houver) e as linhas da pilha, nunca a mensagem.
 * A mensagem de erros do Drizzle traz os parâmetros da consulta (e-mails, nomes): dado pessoal não vai para log.
 */
export function describeForLog(exception: unknown): string {
  if (!(exception instanceof Error)) return "erro desconhecido";
  let code: string | undefined;
  let current: unknown = exception;
  for (let depth = 0; current && typeof current === "object" && depth < 3; depth++) {
    const candidate = (current as { code?: unknown }).code;
    if (typeof candidate === "string") {
      code = candidate;
      break;
    }
    current = (current as { cause?: unknown }).cause;
  }
  const frames = (exception.stack ?? "")
    .split("\n")
    .filter((line) => line.trimStart().startsWith("at "))
    .join("\n");
  return `${exception.name}${code ? ` (code ${code})` : ""}\n${frames}`;
}
