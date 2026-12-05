// Webhook do Jira filtrado pelos projetos mapeados (ADR-0008; spec 002). A regra fica em `syncJiraWebhook`
// (@issue-pilot/integrations), comum ao worker (reconciliação diária da 003); aqui só as dependências da API.
// A feature 003 chama `sync` quando o conjunto de projetos com chave do Jira muda.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { integrationsRepo, type DbClient } from "@issue-pilot/db";
import {
  jiraWebhookUrl,
  syncJiraWebhook,
  withJiraWebhookLock,
  type JiraWebhookSyncResult,
  type RedisLockClient,
} from "@issue-pilot/integrations";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, DB_CLIENT, REDIS } from "../../infra/tokens.js";
import { IntegrationCredentialsService } from "./integration-credentials.service.js";

export type { JiraWebhookSyncResult };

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
    return jiraWebhookUrl(this.config.webhookBaseUrl, integrationId);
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
  sync(
    tenantId: string,
    options: { staleWebhookIds?: string[] } = {},
  ): Promise<JiraWebhookSyncResult> {
    return syncJiraWebhook(
      {
        store: integrationsRepo.jiraWebhookStore(this.db),
        redis: this.redis,
        issueTracker: (id, integration) => this.credentials.issueTracker(id, integration),
        webhookUrl: (integrationId) => this.webhookUrl(integrationId),
        logger: this.logger,
      },
      tenantId,
      options,
    );
  }
}
