import { Module } from "@nestjs/common";
import { REDIS } from "../../infra/tokens.js";
import { IntegrationAdminService } from "./integration-admin.service.js";
import { IntegrationConnectionService } from "./integration-connection.service.js";
import { IntegrationCredentialsService } from "./integration-credentials.service.js";
import { IntegrationsController } from "./integrations.controller.js";
import { JiraWebhookSyncService } from "./jira-webhook-sync.service.js";
import { LinkedAccountsController } from "./linked-accounts.controller.js";
import { LinkedAccountsService } from "./linked-accounts.service.js";
import { OAuthStateStore, type RedisLike } from "./oauth-state.store.js";
import { StatusMappingsController } from "./status-mappings.controller.js";
import { StatusMappingsService } from "./status-mappings.service.js";

/** Módulo de domínio `integrations` (specs/constitution.md §2): conexões com Jira e GitHub e mapeamento de status. */
@Module({
  controllers: [IntegrationsController, LinkedAccountsController, StatusMappingsController],
  providers: [
    {
      provide: OAuthStateStore,
      inject: [REDIS],
      useFactory: (redis: RedisLike) => new OAuthStateStore(redis),
    },
    IntegrationAdminService,
    IntegrationConnectionService,
    IntegrationCredentialsService,
    JiraWebhookSyncService,
    LinkedAccountsService,
    StatusMappingsService,
  ],
  // A feature 003 chama `JiraWebhookSyncService.sync` quando o conjunto de projetos com chave do Jira muda.
  // A feature 009 chama `IntegrationAdminService.disconnectByWebhook` quando o GitHub App é desinstalado.
  exports: [
    OAuthStateStore,
    IntegrationAdminService,
    IntegrationCredentialsService,
    JiraWebhookSyncService,
  ],
})
export class IntegrationsModule {}
