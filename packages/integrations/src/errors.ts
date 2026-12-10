// Erros dos adapters de integração. A mensagem nunca traz token, segredo nem corpo de resposta do fornecedor:
// a API decide o que mostrar a partir do `code`.

export const INTEGRATION_ERROR_CODES = [
  /** Token revogado ou refresh token recusado: é preciso reconectar. */
  "revoked",
  /** O fornecedor recusou por permissão (escopo ou permissão do app insuficiente). */
  "forbidden",
  "not_found",
  /** A instalação do GitHub não está entre as do usuário que voltou do fluxo. */
  "not_installation_owner",
  /** Não há transição do status atual para o status pedido. */
  "transition_unavailable",
  "rate_limited",
  /** Fornecedor fora do ar, timeout ou erro 5xx. */
  "unavailable",
  /**
   * O Jira recusou o webhook porque a mesma conta já tem um registrado com outra URL (o Jira aceita uma URL
   * por conta e app): outro tenant, ou uma conexão antiga, conectou o mesmo site com a mesma conta.
   */
  "webhook_url_conflict",
  /** Resposta em formato inesperado. */
  "invalid_response",
] as const;
export type IntegrationErrorCode = (typeof INTEGRATION_ERROR_CODES)[number];

export class IntegrationError extends Error {
  override readonly name = "IntegrationError";

  constructor(
    readonly code: IntegrationErrorCode,
    message: string = code,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export function isIntegrationError(
  error: unknown,
  code?: IntegrationErrorCode,
): error is IntegrationError {
  return error instanceof IntegrationError && (code === undefined || error.code === code);
}
