// Fluxo de conexão (spec 002): início (URL de autorização com state) e callback. O callback nunca devolve
// erro HTTP ao navegador: sempre redireciona para a tela de Integrações com `resultado`.
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { IntegrationProvider, OAuthCallbackQuery, OAuthResult } from "@issue-pilot/contracts";
import {
  appendEvent,
  identityRepo,
  integrationsRepo,
  isUniqueViolation,
  type DbClient,
  type Tx,
} from "@issue-pilot/db";
import {
  can,
  chooseIssueTrackerSite,
  missingScopes,
  statusAfterConnect,
} from "@issue-pilot/domain";
import {
  isIntegrationError,
  toJiraCredentials,
  type CredentialVault,
  type IntegrationProviders,
} from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { describeForLog } from "../../common/errors/error.filter.js";
import { effectivePermissionsOf } from "../identity/identity-resolver.service.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { AppConfig } from "../../config.js";
import {
  APP_CONFIG,
  CREDENTIAL_VAULT,
  DB_CLIENT,
  INTEGRATION_PROVIDERS,
} from "../../infra/tokens.js";

import { JiraWebhookSyncService } from "./jira-webhook-sync.service.js";
import { OAuthStateStore, type OAuthStatePayload } from "./oauth-state.store.js";

/**
 * Nos até 10 minutos do fluxo, quem iniciou pode ter sido desativado ou perdido `integrations.manage`, e o
 * tenant pode ter sido suspenso: a conexão só é gravada se tudo isso ainda vale.
 */
async function initiatorStillAllowed(tx: Tx, state: OAuthStatePayload): Promise<boolean> {
  const tenant = await identityRepo.getTenant(tx, state.tenantId);
  const user = await identityRepo.findUserById(tx, state.userId);
  if (!tenant || tenant.status !== "active" || !user || user.status !== "active") return false;
  return can(await effectivePermissionsOf(tx, tenant, user.id), "integrations.manage");
}

export interface CallbackOutcome {
  result: OAuthResult;
  /** Integração gravada (para os passos depois do commit, como registrar o webhook). */
  integrationId?: string;
  tenantId?: string;
}

@Injectable()
export class IntegrationConnectionService {
  private readonly logger = new Logger(IntegrationConnectionService.name);

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(INTEGRATION_PROVIDERS) private readonly providers: IntegrationProviders,
    @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
    private readonly states: OAuthStateStore,
    private readonly webhookSync: JiraWebhookSyncService,
  ) {}

  async start(auth: UserAuth, provider: IntegrationProvider): Promise<string> {
    const state = await this.states.create({
      tenantId: auth.tenantId,
      userId: auth.userId,
      provider,
    });
    return provider === "jira"
      ? this.providers.issueTrackerAuth.authorizationUrl(state)
      : this.providers.gitAuth.installUrl(state);
  }

  /** URL do console para onde o callback redireciona. */
  resultUrl(provider: IntegrationProvider, result: OAuthResult): string {
    const url = new URL(`${this.config.appUrl}/integracoes`);
    url.searchParams.set("resultado", result);
    url.searchParams.set("fornecedor", provider);
    return url.toString();
  }

  async callback(
    provider: IntegrationProvider,
    query: Partial<OAuthCallbackQuery>,
  ): Promise<CallbackOutcome> {
    // O state é consumido antes de tudo (inclusive no cancelamento): não serve para uma segunda tentativa.
    const state = query.state ? await this.states.consume(query.state, provider) : null;
    if (!state) return { result: "erro" };
    try {
      return provider === "jira"
        ? await this.connectJira(state, query)
        : await this.connectGithub(state, query);
    } catch (error) {
      this.logger.error(
        isIntegrationError(error)
          ? `Conexão com ${provider} falhou: ${error.code}`
          : describeForLog(error),
      );
      return { result: "erro" };
    }
  }

  private async connectJira(
    state: OAuthStatePayload,
    query: Partial<OAuthCallbackQuery>,
  ): Promise<CallbackOutcome> {
    if (query.error) return { result: query.error === "access_denied" ? "cancelado" : "erro" };
    if (!query.code) return { result: "erro" };

    // Chamadas ao fornecedor fora da transação.
    const { tokens, sites } = await this.providers.issueTrackerAuth.exchangeCode(query.code);
    const missing = missingScopes(this.providers.issueTrackerAuth.requiredScopes, tokens.scopes);
    const status = statusAfterConnect(missing);

    const saved = await this.db.withTenant(state.tenantId, async (tx) => {
      if (!(await initiatorStillAllowed(tx, state))) return null;
      // Reconectar zera os dados do webhook na linha: os ids antigos são apagados no Jira depois.
      const previous = await integrationsRepo.findIntegrationByProvider(tx, "jira");
      // A Atlassian lista todos os sites já autorizados pela conta: na reconexão vale o já conectado;
      // com vários e nenhum conectado, não dá para saber qual a pessoa escolheu (spec 002 › Decisões).
      const choice = chooseIssueTrackerSite(
        sites.map((s) => s.id),
        previous?.externalAccountId ?? null,
      );
      if (!("siteId" in choice)) return { ambiguous: true as const };
      const site = sites.find((s) => s.id === choice.siteId)!;
      const encryptedCredentials = await this.vault.seal(
        integrationsRepo.tenantDataKeyStore(tx),
        state.tenantId,
        toJiraCredentials(tokens),
      );
      const row = await integrationsRepo.upsertConnectedIntegration(tx, {
        id: uuidv7(),
        tenantId: state.tenantId,
        kind: "issue_tracker",
        provider: "jira",
        status,
        externalAccount: site.url,
        externalAccountId: site.id,
        grantedScopes: tokens.scopes,
        encryptedCredentials,
        connectedBy: state.userId,
      });
      await appendEvent(tx, {
        tenantId: state.tenantId,
        eventType: "integration.connected",
        actorType: "user",
        actorId: state.userId,
        payload: {
          integrationId: row.id,
          provider: "jira",
          status,
          externalAccount: site.url,
          ...(missing.length > 0 ? { missingScopes: missing } : {}),
        },
      });
      return {
        ambiguous: false as const,
        integrationId: row.id,
        staleWebhookIds: previous?.webhookExternalIds ?? [],
      };
    });
    if (!saved) return { result: "erro" };
    if (saved.ambiguous) return { result: "varios_sites" };

    // Depois do commit: registra o webhook se já houver projeto mapeado. Falhar aqui não desfaz a conexão;
    // a próxima sincronização (mudança de projetos ou job diário) tenta de novo.
    try {
      await this.webhookSync.sync(state.tenantId, { staleWebhookIds: saved.staleWebhookIds });
    } catch (error) {
      this.logger.error(
        isIntegrationError(error)
          ? `Registro do webhook do Jira falhou: ${error.code}`
          : describeForLog(error),
      );
    }
    return {
      result: missing.length > 0 ? "escopos" : "conectado",
      integrationId: saved.integrationId,
      tenantId: state.tenantId,
    };
  }

  /**
   * GitHub App instalado com autorização do usuário: o GitHub volta com `code`, `installation_id` e
   * `setup_action`. O `installation_id` sozinho não prova nada: a posse é conferida com o token do usuário.
   */
  private async connectGithub(
    state: OAuthStatePayload,
    query: Partial<OAuthCallbackQuery>,
  ): Promise<CallbackOutcome> {
    // Membro sem permissão pediu a instalação ao dono da organização: nada a conectar ainda.
    if (query.setup_action === "request") return { result: "pedido_enviado" };
    if (query.error) return { result: query.error === "access_denied" ? "cancelado" : "erro" };
    const installationId = query.installation_id;
    if (!query.code || !installationId || !/^\d+$/.test(installationId)) return { result: "erro" };

    const gitAuth = this.providers.gitAuth;
    await gitAuth.verifyInstallationOwner(query.code, installationId);
    const installation = await gitAuth.getInstallation(installationId);
    const missing = missingScopes(gitAuth.requiredPermissions, installation.grantedPermissions);
    const status = statusAfterConnect(missing);

    let integrationId: string | null;
    try {
      integrationId = await this.db.withTenant(state.tenantId, async (tx) => {
        if (!(await initiatorStillAllowed(tx, state))) return null;
        const row = await integrationsRepo.upsertConnectedIntegration(tx, {
          id: uuidv7(),
          tenantId: state.tenantId,
          kind: "git",
          provider: "github",
          status,
          externalAccount: installation.accountLogin,
          externalAccountId: installation.id,
          grantedScopes: installation.grantedPermissions,
          // O token de instalação é emitido na hora com o JWT do app: nada a guardar.
          encryptedCredentials: null,
          connectedBy: state.userId,
        });
        await appendEvent(tx, {
          tenantId: state.tenantId,
          eventType: "integration.connected",
          actorType: "user",
          actorId: state.userId,
          payload: {
            integrationId: row.id,
            provider: "github",
            status,
            externalAccount: installation.accountLogin,
            ...(missing.length > 0 ? { missingScopes: missing } : {}),
          },
        });
        return row.id;
      });
    } catch (error) {
      // A instalação já roteia os webhooks de outro tenant (ADR-0008): recusa sem gravar nada.
      if (isUniqueViolation(error, "integrations_github_installation_key")) {
        return { result: "instalacao_em_uso" };
      }
      throw error;
    }
    if (!integrationId) return { result: "erro" };
    return {
      result: missing.length > 0 ? "escopos" : "conectado",
      integrationId,
      tenantId: state.tenantId,
    };
  }
}
