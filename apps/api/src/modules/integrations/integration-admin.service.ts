// Testar conexão e desconectar (spec 002). Chamadas ao fornecedor ficam fora das transações; o estado da
// integração e o evento de domínio são gravados juntos.
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Integration } from "@issue-pilot/contracts";
import { appendEvent, integrationsRepo, type DbClient, type IntegrationRow } from "@issue-pilot/db";
import { missingScopes } from "@issue-pilot/domain";
import {
  isIntegrationError,
  type IntegrationErrorCode,
  type IntegrationProviders,
} from "@issue-pilot/integrations";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT, INTEGRATION_PROVIDERS } from "../../infra/tokens.js";
import { IntegrationCredentialsService } from "./integration-credentials.service.js";
import { JiraWebhookSyncService } from "./jira-webhook-sync.service.js";
import { requiredScopesFor, toIntegration } from "./mappers.js";
import {
  integrationUnavailable,
  needsReconnect,
  reconnectMessage,
  unresponsiveMessage,
} from "./provider-messages.js";

const unavailable = (provider: IntegrationRow["provider"]) =>
  integrationUnavailable(unresponsiveMessage(provider));

@Injectable()
export class IntegrationAdminService {
  private readonly logger = new Logger(IntegrationAdminService.name);

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(INTEGRATION_PROVIDERS) private readonly providers: IntegrationProviders,
    private readonly credentials: IntegrationCredentialsService,
    private readonly webhookSync: JiraWebhookSyncService,
  ) {}

  private async find(auth: UserAuth, integrationId: string): Promise<IntegrationRow> {
    const row = await this.db.withTenant(auth.tenantId, (tx) =>
      integrationsRepo.findIntegration(tx, integrationId),
    );
    if (!row || row.status === "disconnected")
      throw ApiError.notFound("Integração não encontrada.");
    return row;
  }

  /** POST /integrations/{id}/test. */
  async test(auth: UserAuth, integrationId: string): Promise<Integration> {
    const row = await this.find(auth, integrationId);
    let failure: IntegrationErrorCode | null = null;
    try {
      if (row.provider === "jira") {
        await (await this.credentials.issueTracker(auth.tenantId, row)).testConnection();
      } else {
        await this.providers.gitAuth.getInstallation(row.externalAccountId);
      }
    } catch (error) {
      if (!isIntegrationError(error)) throw error;
      if (!needsReconnect(error.code)) {
        this.logger.warn(`Teste da integração ${row.provider} indisponível: ${error.code}`);
        throw unavailable(row.provider);
      }
      failure = error.code;
    }

    // Sucesso não apaga escopos faltando: a integração continua com erro até reconectar.
    const missing = missingScopes(requiredScopesFor(row.provider), row.grantedScopes);
    const status = failure || missing.length > 0 ? "error" : "connected";
    const updated = await this.db.withTenant(auth.tenantId, async (tx) => {
      await integrationsRepo.updateIntegration(tx, row.id, {
        status,
        lastTestedAt: new Date(),
        lastTestError: failure ? reconnectMessage(row.provider) : null,
      });
      if (status !== row.status) {
        await appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: "integration.status_changed",
          actorType: "user",
          actorId: auth.userId,
          payload: {
            integrationId: row.id,
            provider: row.provider,
            from: row.status,
            to: status,
            ...(failure ? { reason: failure } : {}),
          },
        });
      }
      return (await integrationsRepo.findIntegrationView(tx, row.id))!;
    });
    return toIntegration(updated);
  }

  /**
   * DELETE /integrations/{id}. Jira: apaga os webhooks (melhor esforço) e as credenciais, sob a mesma trava da
   * sincronização do webhook. GitHub: desinstala o app da organização; se o GitHub estiver fora do ar, nada
   * muda (o app continuaria com acesso).
   */
  async disconnect(auth: UserAuth, integrationId: string): Promise<void> {
    const row = await this.find(auth, integrationId);
    if (row.provider === "github") {
      try {
        await this.providers.gitAuth.uninstall(row.externalAccountId);
      } catch (error) {
        // Já desinstalado direto no GitHub: só falta marcar aqui.
        if (!isIntegrationError(error, "not_found")) {
          this.logger.warn(
            `Desinstalação do GitHub App falhou: ${isIntegrationError(error) ? error.code : "erro"}`,
          );
          throw unavailable("github");
        }
      }
      await this.markDisconnected(auth, row);
      return;
    }

    await this.webhookSync.withWebhookLock(row.id, async () => {
      // Relida sob a trava: uma sincronização pode ter acabado de trocar o webhook.
      const current = await this.db.withTenant(auth.tenantId, (tx) =>
        integrationsRepo.findIntegration(tx, row.id),
      );
      if (!current || current.status === "disconnected") return;
      if (current.webhookExternalIds.length > 0) {
        try {
          const tracker = await this.credentials.issueTracker(auth.tenantId, current);
          await tracker.deleteWebhooks(current.webhookExternalIds);
        } catch (error) {
          // Credencial revogada ou Jira fora: as credenciais saem do mesmo jeito; o webhook órfão expira
          // em até 30 dias e as entregas para uma integração desconectada são ignoradas (ADR-0008).
          this.logger.warn(
            `Webhooks do Jira não foram apagados ao desconectar: ${isIntegrationError(error) ? error.code : "erro"}`,
          );
        }
      }
      await this.markDisconnected(auth, current);
    });
  }

  /**
   * O GitHub App foi desinstalado direto no GitHub (webhook `installation` com a ação `deleted`; feature
   * 009): a integração fica desconectada, como no desconectar do console, sem chamar o GitHub (o app já não
   * existe lá). Devolve `false` se a integração não existe ou já estava desconectada.
   */
  async disconnectByWebhook(tenantId: string, integrationId: string): Promise<boolean> {
    return this.db.withTenant(tenantId, async (tx) => {
      const row = await integrationsRepo.lockIntegration(tx, integrationId);
      if (!row || row.provider !== "github" || row.status === "disconnected") return false;
      await integrationsRepo.updateIntegration(tx, row.id, {
        status: "disconnected",
        encryptedCredentials: null,
        webhookExternalIds: [],
        webhookJql: null,
        webhookExpiresAt: null,
      });
      await appendEvent(tx, {
        tenantId,
        eventType: "integration.disconnected",
        actorType: "webhook",
        actorId: "github",
        payload: {
          integrationId: row.id,
          provider: row.provider,
          externalAccount: row.externalAccount,
          reason: "installation_deleted",
        },
      });
      return true;
    });
  }

  private async markDisconnected(auth: UserAuth, row: IntegrationRow): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      await integrationsRepo.updateIntegration(tx, row.id, {
        status: "disconnected",
        encryptedCredentials: null,
        webhookExternalIds: [],
        webhookJql: null,
        webhookExpiresAt: null,
      });
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "integration.disconnected",
        actorType: "user",
        actorId: auth.userId,
        payload: {
          integrationId: row.id,
          provider: row.provider,
          externalAccount: row.externalAccount,
        },
      });
    });
  }
}
