// Job diário `jira.webhooks.reconcile` (feature 003): a API sincroniza o webhook do Jira depois de cada mudança
// no conjunto de projetos com chave, mas uma falha ali só é logada. Este job passa por todas as integrações do
// Jira conectadas e refaz o webhook que ficou diferente dos projetos mapeados (filtro igual → nenhuma chamada ao
// Jira). Mesmo caminho da API (`syncJiraWebhook`, sob a trava do webhook). Uma falha não interrompe as outras.
import { integrationsRepo, type DbClient } from "@issue-pilot/db";
import {
  isIntegrationError,
  jiraAccessTokenFor,
  jiraWebhookUrl,
  syncJiraWebhook,
  type CredentialVault,
  type IntegrationProviders,
  type JiraWebhookSyncDeps,
  type JiraWebhookSyncResult,
  type RedisLockClient,
} from "@issue-pilot/integrations";
import { log } from "../logger.js";

export interface JiraWebhookReconcileDeps {
  db: DbClient;
  providers: IntegrationProviders;
  vault: CredentialVault;
  redis: RedisLockClient;
  /** Base pública dos webhooks (`WEBHOOK_BASE_URL` ou `API_URL`), a mesma da API. */
  webhookBaseUrl: string;
  now?: () => Date;
}

export type JiraWebhookReconcileOutcome =
  | { tenantId: string; integrationId: string; result: JiraWebhookSyncResult["action"] }
  | { tenantId: string; integrationId: string; result: "error"; code: string };

function syncDeps(deps: JiraWebhookReconcileDeps): JiraWebhookSyncDeps {
  return {
    store: integrationsRepo.jiraWebhookStore(deps.db),
    redis: deps.redis,
    issueTracker: async (tenantId, integration) =>
      deps.providers.issueTracker.create({
        siteId: integration.externalAccountId,
        accessToken: await jiraAccessTokenFor(
          {
            store: integrationsRepo.credentialStore(deps.db),
            vault: deps.vault,
            auth: deps.providers.issueTrackerAuth,
            now: deps.now,
          },
          tenantId,
          integration.id,
        ),
      }),
    webhookUrl: (integrationId) => jiraWebhookUrl(deps.webhookBaseUrl, integrationId),
    logger: { warn: (message) => log("warn", message) },
  };
}

export async function reconcileJiraWebhooks(
  deps: JiraWebhookReconcileDeps,
  onUnexpected: (integrationId: string, error: unknown) => void = () => {},
): Promise<JiraWebhookReconcileOutcome[]> {
  const sync = syncDeps(deps);
  const outcomes: JiraWebhookReconcileOutcome[] = [];
  for (const { tenantId, integrationId } of await deps.db.listConnectedJiraIntegrations()) {
    try {
      const { action } = await syncJiraWebhook(sync, tenantId);
      outcomes.push({ tenantId, integrationId, result: action });
    } catch (error) {
      if (isIntegrationError(error)) {
        outcomes.push({ tenantId, integrationId, result: "error", code: error.code });
      } else {
        onUnexpected(integrationId, error);
        outcomes.push({ tenantId, integrationId, result: "error", code: "unexpected" });
      }
    }
  }
  return outcomes;
}
