// Resultados da volta do fornecedor (`?resultado=` do callback, contracts/openapi.yaml). Compartilhado pela
// página (servidor) e pela tela (cliente); a lista vem do pacote de contratos, a mesma que a API usa.
import { OAUTH_RESULTS, type OAuthResult } from "@issue-pilot/contracts";

export const CONNECTION_RESULTS = OAUTH_RESULTS;
export type ConnectionResult = OAuthResult;

export const isConnectionResult = (value: unknown): value is ConnectionResult =>
  typeof value === "string" && (CONNECTION_RESULTS as readonly string[]).includes(value);
