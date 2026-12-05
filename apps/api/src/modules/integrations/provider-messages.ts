// Textos da spec 002 para falhas do fornecedor, a partir do `code` do adapter (a mensagem do adapter nunca
// vai para a tela): credencial ou instalação perdida pede reconexão; o resto é indisponibilidade.
import type { IntegrationProvider } from "@issue-pilot/contracts";
import type { IntegrationErrorCode } from "@issue-pilot/integrations";
import { ApiError } from "../../common/errors/api-error.js";

const PROVIDER_NAMES: Record<IntegrationProvider, string> = { jira: "Jira", github: "GitHub" };

/** Falhas que pedem reconexão (credencial ou instalação perdida); as outras são indisponibilidade. */
export const RECONNECT_CODES: readonly IntegrationErrorCode[] = [
  "revoked",
  "forbidden",
  "not_found",
];

export const needsReconnect = (code: IntegrationErrorCode): boolean =>
  RECONNECT_CODES.includes(code);

export const reconnectMessage = (provider: IntegrationProvider) =>
  `Não foi possível acessar o ${PROVIDER_NAMES[provider]}. Reconecte a integração.`;

export const unresponsiveMessage = (provider: IntegrationProvider) =>
  `O ${PROVIDER_NAMES[provider]} não respondeu. Tente de novo em alguns minutos.`;

export const integrationUnavailable = (message: string) =>
  new ApiError(424, "INTEGRATION_UNAVAILABLE", message);

/** 424 com o texto certo para o `code` da falha. */
export const providerFailure = (provider: IntegrationProvider, code: IntegrationErrorCode) =>
  integrationUnavailable(
    needsReconnect(code) ? reconnectMessage(provider) : unresponsiveMessage(provider),
  );
