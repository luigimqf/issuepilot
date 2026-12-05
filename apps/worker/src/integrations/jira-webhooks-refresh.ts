// Job diário `jira.webhooks.refresh` (spec 002, ADR-0008): webhooks dinâmicos do Jira expiram 30 dias depois do
// registro; renova os que vencem em até 7 dias (seis tentativas antes de vencer, se o Jira estiver fora).
// Credencial perdida (revogada, sem permissão) → integração `error` + `integration.status_changed`.
// As chamadas ao Jira ficam fora da transação; as gravações não acontecem numa integração que foi
// desconectada nesse meio-tempo. Cada renovação roda sob a trava do webhook (a mesma da sincronização e do
// desconectar na API) e relê a linha dentro dela: uma sincronização pode ter acabado de trocar os ids.
import { appendEvent, integrationsRepo, type DbClient } from "@issue-pilot/db";
import {
  isIntegrationError,
  jiraAccessTokenFor,
  withJiraWebhookLock,
  type CredentialVault,
  type IntegrationProviders,
  type RedisLockClient,
} from "@issue-pilot/integrations";

export const JIRA_WEBHOOK_REFRESH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Mesmo texto do teste de conexão na API (spec 002 › Textos da interface). */
const RECONNECT_MESSAGE = "Não foi possível acessar o Jira. Reconecte a integração.";
const RECONNECT_CODES = new Set(["revoked", "forbidden", "not_found"]);

export interface JiraWebhookRefreshDeps {
  db: DbClient;
  providers: IntegrationProviders;
  vault: CredentialVault;
  /** Redis da trava do webhook (`withJiraWebhookLock`). */
  redis: RedisLockClient;
  now?: () => Date;
}

export type JiraWebhookRefreshOutcome =
  | { integrationId: string; tenantId: string; result: "refreshed"; expiresAt: Date }
  | { integrationId: string; tenantId: string; result: "skipped" }
  | { integrationId: string; tenantId: string; result: "error"; code: string };

/** Mesmo caminho da API (`jiraAccessTokenFor`): lê, trava a linha e renova o token rotativo. */
function accessToken(deps: JiraWebhookRefreshDeps, tenantId: string, integrationId: string) {
  return jiraAccessTokenFor(
    {
      store: integrationsRepo.credentialStore(deps.db),
      vault: deps.vault,
      auth: deps.providers.issueTrackerAuth,
      now: deps.now,
    },
    tenantId,
    integrationId,
  );
}

function refreshOne(
  deps: JiraWebhookRefreshDeps,
  tenantId: string,
  integrationId: string,
): Promise<JiraWebhookRefreshOutcome> {
  return withJiraWebhookLock(deps.redis, integrationId, () =>
    refreshUnderLock(deps, tenantId, integrationId),
  );
}

/** Sob a trava: a linha é lida aqui dentro, depois de qualquer sincronização em andamento. */
async function refreshUnderLock(
  deps: JiraWebhookRefreshDeps,
  tenantId: string,
  integrationId: string,
): Promise<JiraWebhookRefreshOutcome> {
  const row = await deps.db.withTenant(tenantId, (tx) =>
    integrationsRepo.findIntegration(tx, integrationId),
  );
  if (!row || row.status === "disconnected" || row.webhookExternalIds.length === 0) {
    return { integrationId, tenantId, result: "skipped" };
  }
  try {
    const tracker = deps.providers.issueTracker.create({
      siteId: row.externalAccountId,
      accessToken: await accessToken(deps, tenantId, integrationId),
    });
    const { expiresAt } = await tracker.refreshWebhooks(row.webhookExternalIds);
    const updated = await deps.db.withTenant(tenantId, (tx) =>
      integrationsRepo.updateActiveIntegration(tx, integrationId, { webhookExpiresAt: expiresAt }),
    );
    if (!updated) return { integrationId, tenantId, result: "skipped" };
    return { integrationId, tenantId, result: "refreshed", expiresAt };
  } catch (error) {
    if (!isIntegrationError(error)) throw error;
    if (RECONNECT_CODES.has(error.code)) {
      const marked = await deps.db.withTenant(tenantId, async (tx) => {
        // Desconectada no meio-tempo (credenciais apagadas): continua desconectada, sem evento.
        const before = await integrationsRepo.lockIntegration(tx, integrationId);
        if (!before || before.status === "disconnected") return false;
        await integrationsRepo.updateIntegration(tx, integrationId, {
          status: "error",
          lastTestError: RECONNECT_MESSAGE,
        });
        if (before.status !== "error") {
          await appendEvent(tx, {
            tenantId,
            eventType: "integration.status_changed",
            actorType: "system",
            actorId: "worker:jira.webhooks.refresh",
            payload: {
              integrationId,
              provider: "jira",
              from: before.status,
              to: "error",
              reason: error.code,
            },
          });
        }
        return true;
      });
      if (!marked) return { integrationId, tenantId, result: "skipped" };
    }
    // Indisponível ou limite de requisições: tenta de novo amanhã (a janela dá seis tentativas).
    return { integrationId, tenantId, result: "error", code: error.code };
  }
}

/**
 * Renova os webhooks que vencem até `now + 7 dias`, em todos os tenants (a lista vem de uma função
 * SECURITY DEFINER que devolve só tenant e integração). Uma integração com problema não impede as outras.
 */
export async function refreshDueJiraWebhooks(
  deps: JiraWebhookRefreshDeps,
  onUnexpected: (integrationId: string, error: unknown) => void = () => {},
): Promise<JiraWebhookRefreshOutcome[]> {
  const now = deps.now ?? (() => new Date());
  const due = await deps.db.listJiraWebhooksDueForRefresh(
    new Date(now().getTime() + JIRA_WEBHOOK_REFRESH_WINDOW_MS),
  );
  const outcomes: JiraWebhookRefreshOutcome[] = [];
  for (const { tenantId, integrationId } of due) {
    try {
      outcomes.push(await refreshOne(deps, tenantId, integrationId));
    } catch (error) {
      onUnexpected(integrationId, error);
      outcomes.push({ integrationId, tenantId, result: "error", code: "unexpected" });
    }
  }
  return outcomes;
}
