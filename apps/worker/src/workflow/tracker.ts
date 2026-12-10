// O que os jobs de sincronização e de comentário têm em comum (feature 009): abrir o issue tracker do tenant
// com o token renovado e classificar a falha do fornecedor.
import { integrationsRepo, type DbClient, type IntegrationRow } from "@issue-pilot/db";
import { UNRECOVERABLE_SYNC_ERRORS, type ExternalSyncError } from "@issue-pilot/domain";
import {
  isIntegrationError,
  jiraAccessTokenFor,
  type CredentialVault,
  type IntegrationProviders,
  type IssueTrackerProvider,
} from "@issue-pilot/integrations";

export interface TrackerDeps {
  db: DbClient;
  providers: IntegrationProviders;
  vault: CredentialVault;
  now?: () => Date;
}

/** Falha que encerra o job sem chamar o fornecedor (não há integração conectada). */
export class TrackerUnavailableError extends Error {
  constructor(readonly code: ExternalSyncError) {
    super(code);
    this.name = "TrackerUnavailableError";
  }
}

/**
 * Issue tracker do tenant, com o token renovado se preciso (mesmo caminho da API, `jiraAccessTokenFor`).
 * Sem integração conectada → `TrackerUnavailableError("disconnected")`.
 */
export async function openIssueTracker(
  deps: TrackerDeps,
  tenantId: string,
  integration: IntegrationRow | null,
): Promise<IssueTrackerProvider> {
  if (!integration || integration.status === "disconnected") {
    throw new TrackerUnavailableError("disconnected");
  }
  const accessToken = await jiraAccessTokenFor(
    {
      store: integrationsRepo.credentialStore(deps.db),
      vault: deps.vault,
      auth: deps.providers.issueTrackerAuth,
      now: deps.now,
    },
    tenantId,
    integration.id,
  );
  return deps.providers.issueTracker.create({
    siteId: integration.externalAccountId,
    accessToken,
    // Endereço do site no navegador (o adapter monta o endereço da tarefa; feature 010).
    siteUrl: integration.externalAccount,
  });
}

/**
 * Código gravado para a falha. Erros do fornecedor mantêm o código quando ele está no catálogo do domínio
 * (`not_found`, `forbidden`, `revoked`, `transition_unavailable`); o resto (fora do ar, limite de
 * requisições, resposta inesperada, erro interno) vira `unavailable`.
 */
export function syncErrorOf(error: unknown): ExternalSyncError {
  if (error instanceof TrackerUnavailableError) return error.code;
  if (isIntegrationError(error)) {
    switch (error.code) {
      case "not_found":
      case "forbidden":
      case "revoked":
      case "transition_unavailable":
        return error.code;
      default:
        return "unavailable";
    }
  }
  return "unavailable";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Os dados do job vêm do Redis: confere o formato antes de usar (o worker não depende do Zod). */
export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Não se resolve sozinho: o job termina na hora, sem as 8 tentativas. */
export const isUnrecoverable = (code: ExternalSyncError) =>
  UNRECOVERABLE_SYNC_ERRORS.includes(code);
