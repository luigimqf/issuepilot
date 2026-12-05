// Webhook do Jira filtrado pelos projetos mapeados (ADR-0008; spec 002): `project IN (<chaves>)`. Um webhook
// dinâmico não se edita: mudar o filtro é apagar e registrar de novo. Sem projeto mapeado, não há webhook.
// Exportado para a feature 003, que chama `sync` quando o conjunto de projetos com chave do Jira muda.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { integrationsRepo, type DbClient } from "@issue-pilot/db";
import {
  isIntegrationError,
  jiraProjectFilter,
  withJiraWebhookLock,
  type RedisLockClient,
} from "@issue-pilot/integrations";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, DB_CLIENT, REDIS } from "../../infra/tokens.js";
import { IntegrationCredentialsService } from "./integration-credentials.service.js";

export interface JiraWebhookSyncResult {
  action: "none" | "registered" | "removed" | "skipped";
  filter: string | null;
}

@Injectable()
export class JiraWebhookSyncService {
  private readonly logger = new Logger(JiraWebhookSyncService.name);

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(REDIS) private readonly redis: RedisLockClient,
    private readonly credentials: IntegrationCredentialsService,
  ) {}

  webhookUrl(integrationId: string): string {
    return `${this.config.webhookBaseUrl}/webhooks/jira/${integrationId}`;
  }

  /**
   * Trava do webhook de uma integração no Redis (`withJiraWebhookLock`, a mesma do worker). A sincronização,
   * o desconectar e a renovação passam por ela, para um não registrar, apagar ou renovar no meio do outro.
   */
  withWebhookLock<T>(integrationId: string, fn: () => Promise<T>): Promise<T> {
    return withJiraWebhookLock(this.redis, integrationId, fn);
  }

  /**
   * Deixa o webhook do Jira do tenant igual ao conjunto atual de projetos mapeados. `staleWebhookIds`: ids
   * de uma conexão anterior que a reconexão esqueceu e que precisam ser apagados no Jira.
   */
  async sync(
    tenantId: string,
    options: { staleWebhookIds?: string[] } = {},
  ): Promise<JiraWebhookSyncResult> {
    const integration = await this.db.withTenant(tenantId, (tx) =>
      integrationsRepo.findIntegrationByProvider(tx, "jira"),
    );
    // Só com a conexão saudável (escopo faltando inclui `manage:jira-webhook`).
    if (!integration || integration.status !== "connected")
      return { action: "skipped", filter: null };

    return this.withWebhookLock(integration.id, async () => {
      // Relido sob a trava: outra sincronização pode ter acabado de gravar.
      const { row, keys } = await this.db.withTenant(tenantId, async (tx) => ({
        row: await integrationsRepo.findIntegration(tx, integration.id),
        keys: await integrationsRepo.listMappedIssueTrackerProjectKeys(tx),
      }));
      if (!row || row.status !== "connected") return { action: "skipped", filter: null };
      const filter = keys.length > 0 ? jiraProjectFilter(keys) : null;
      const stale = options.staleWebhookIds ?? [];
      const registered = row.webhookExternalIds.length > 0;
      if (stale.length === 0 && filter === row.webhookJql && (filter === null) === !registered) {
        return { action: "none", filter };
      }

      // Chamadas ao Jira fora da transação.
      const tracker = await this.credentials.issueTracker(tenantId, row);
      const toDelete = [...new Set([...stale, ...row.webhookExternalIds])];
      if (toDelete.length > 0) {
        try {
          await tracker.deleteWebhooks(toDelete);
        } catch (error) {
          // Webhook já apagado no Jira (ou de outro usuário da conexão anterior): segue e registra o novo.
          if (!isIntegrationError(error, "not_found") && !isIntegrationError(error, "forbidden"))
            throw error;
          this.logger.warn(`Webhooks antigos do Jira não foram apagados: ${error.code}`);
        }
      }
      const created = filter
        ? await tracker.registerWebhook({ url: this.webhookUrl(row.id), filter })
        : null;
      const saved = await this.db.withTenant(tenantId, (tx) =>
        integrationsRepo.updateActiveIntegration(tx, row.id, {
          webhookExternalIds: created?.ids ?? [],
          webhookJql: filter,
          webhookExpiresAt: created?.expiresAt ?? null,
        }),
      );
      if (!saved) {
        // Desconectada enquanto o Jira respondia (fora desta trava, ex. credenciais removidas): o webhook
        // novo não fica órfão. Melhor esforço: se falhar, ele expira em até 30 dias.
        if (created) {
          await tracker.deleteWebhooks(created.ids).catch((error: unknown) => {
            this.logger.warn(
              `Webhook do Jira criado numa integração desconectada não foi apagado: ${isIntegrationError(error) ? error.code : "erro"}`,
            );
          });
        }
        return { action: "skipped", filter: null };
      }
      return { action: created ? "registered" : "removed", filter };
    });
  }
}
