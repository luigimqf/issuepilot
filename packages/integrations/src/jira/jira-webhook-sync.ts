// Webhook do Jira filtrado pelos projetos mapeados (ADR-0008; spec 002): `project IN (<chaves>)`. Um webhook
// dinâmico não se edita: mudar o filtro é apagar e registrar de novo. Sem projeto mapeado, não há webhook.
// Comum à API (criar, mudar a chave, arquivar e desarquivar projeto; conectar) e ao worker (reconciliação diária,
// feature 003). A persistência entra pela interface `JiraWebhookStore` (adaptador em @issue-pilot/db).
import { isIntegrationError } from "../errors.js";
import type { IssueTrackerProvider } from "../issue-tracker/issue-tracker-provider.js";
import { jiraProjectFilter } from "./jql.js";
import { withJiraWebhookLock, type RedisLockClient } from "./jira-webhook-lock.js";

/** O que a sincronização lê da integração do Jira. */
export interface JiraWebhookIntegration {
  id: string;
  status: string;
  externalAccountId: string;
  webhookExternalIds: string[];
  webhookJql: string | null;
}

export interface JiraWebhookStore {
  /** Integração do Jira do tenant (qualquer status), ou `null`. */
  findJiraIntegration(tenantId: string): Promise<JiraWebhookIntegration | null>;
  /** Relê a integração e as chaves dos projetos ativos com chave (sob a trava). */
  readForSync(
    tenantId: string,
    integrationId: string,
  ): Promise<{ integration: JiraWebhookIntegration | null; keys: string[] }>;
  /** Grava o webhook; `false` se a integração foi desconectada nesse meio-tempo (nada gravado). */
  saveWebhook(
    tenantId: string,
    integrationId: string,
    values: {
      webhookExternalIds: string[];
      webhookJql: string | null;
      webhookExpiresAt: Date | null;
    },
  ): Promise<boolean>;
}

export interface JiraWebhookSyncDeps {
  store: JiraWebhookStore;
  redis: RedisLockClient;
  /** Issue tracker com um token válido (renovado se preciso). */
  issueTracker(
    tenantId: string,
    integration: JiraWebhookIntegration,
  ): Promise<IssueTrackerProvider>;
  /** URL pública do webhook da integração. */
  webhookUrl(integrationId: string): string;
  logger?: { warn(message: string): void };
}

export interface JiraWebhookSyncResult {
  action: "none" | "registered" | "removed" | "skipped";
  filter: string | null;
}

/** URL pública do webhook de uma integração do Jira (a mesma na API e no worker). */
export const jiraWebhookUrl = (webhookBaseUrl: string, integrationId: string) =>
  `${webhookBaseUrl.replace(/\/+$/, "")}/webhooks/jira/${integrationId}`;

const SKIPPED: JiraWebhookSyncResult = { action: "skipped", filter: null };

/**
 * Deixa o webhook do Jira do tenant igual ao conjunto atual de projetos mapeados. `staleWebhookIds`: ids de
 * uma conexão anterior que a reconexão esqueceu e que precisam ser apagados no Jira. Roda sob a trava do
 * webhook (`withJiraWebhookLock`), a mesma do desconectar e da renovação.
 */
export async function syncJiraWebhook(
  deps: JiraWebhookSyncDeps,
  tenantId: string,
  options: { staleWebhookIds?: string[] } = {},
): Promise<JiraWebhookSyncResult> {
  const integration = await deps.store.findJiraIntegration(tenantId);
  // Só com a conexão saudável (escopo faltando inclui `manage:jira-webhook`).
  if (!integration || integration.status !== "connected") return SKIPPED;

  return withJiraWebhookLock(deps.redis, integration.id, async () => {
    // Relido sob a trava: outra sincronização pode ter acabado de gravar.
    const { integration: row, keys } = await deps.store.readForSync(tenantId, integration.id);
    if (!row || row.status !== "connected") return SKIPPED;
    const filter = keys.length > 0 ? jiraProjectFilter(keys) : null;
    const stale = options.staleWebhookIds ?? [];
    const registered = row.webhookExternalIds.length > 0;
    if (stale.length === 0 && filter === row.webhookJql && (filter === null) === !registered) {
      return { action: "none", filter };
    }

    // Chamadas ao Jira fora da transação.
    const tracker = await deps.issueTracker(tenantId, row);
    const toDelete = [...new Set([...stale, ...row.webhookExternalIds])];
    if (toDelete.length > 0) {
      try {
        await tracker.deleteWebhooks(toDelete);
      } catch (error) {
        // Webhook já apagado no Jira (ou de outro usuário da conexão anterior): segue e registra o novo.
        if (!isIntegrationError(error, "not_found") && !isIntegrationError(error, "forbidden"))
          throw error;
        deps.logger?.warn(`Webhooks antigos do Jira não foram apagados: ${error.code}`);
      }
    }
    const created = filter
      ? await tracker.registerWebhook({ url: deps.webhookUrl(row.id), filter })
      : null;
    const saved = await deps.store.saveWebhook(tenantId, row.id, {
      webhookExternalIds: created?.ids ?? [],
      webhookJql: filter,
      webhookExpiresAt: created?.expiresAt ?? null,
    });
    if (!saved) {
      // Desconectada enquanto o Jira respondia (fora desta trava, ex. credenciais removidas): o webhook novo
      // não fica órfão. Melhor esforço: se falhar, ele expira em até 30 dias.
      if (created) {
        await tracker.deleteWebhooks(created.ids).catch((error: unknown) => {
          deps.logger?.warn(
            `Webhook do Jira criado numa integração desconectada não foi apagado: ${isIntegrationError(error) ? error.code : "erro"}`,
          );
        });
      }
      return SKIPPED;
    }
    return { action: created ? "registered" : "removed", filter };
  });
}
