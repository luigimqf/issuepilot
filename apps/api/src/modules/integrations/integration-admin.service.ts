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

const PROVIDER_NAMES = { jira: "Jira", github: "GitHub" } as const;

/** Falhas que pedem reconexão (credencial ou instalação perdida); as outras são indisponibilidade. */
const RECONNECT_CODES: IntegrationErrorCode[] = ["revoked", "forbidden", "not_found"];

export const testFailedMessage = (provider: IntegrationRow["provider"]) =>
  `Não foi possível acessar o ${PROVIDER_NAMES[provider]}. Reconecte a integração.`;

const unavailable = (provider: IntegrationRow["provider"]) =>
  new ApiError(
    424,
    "INTEGRATION_UNAVAILABLE",
    `O ${PROVIDER_NAMES[provider]} não respondeu. Tente de novo em alguns minutos.`,
  );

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
      if (!RECONNECT_CODES.includes(error.code)) {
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
        lastTestError: failure ? testFailedMessage(row.provider) : null,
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
