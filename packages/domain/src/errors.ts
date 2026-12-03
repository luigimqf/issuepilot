/** Códigos de erro de regra de negócio (subconjunto de Error.code em contracts/openapi.yaml). */
export type DomainErrorCode =
  "LAST_TENANT_ADMIN" | "INVITATION_EXPIRED" | "CONFLICT" | "INVALID_TRANSITION";

/** Violação de regra de negócio. A mensagem é em pt-BR, pronta para exibir. */
export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}
