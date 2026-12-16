// Fluxo de conexão (spec 002): início (URL de autorização com state) e callback. O callback nunca devolve
// erro HTTP ao navegador: sempre redireciona para o console com `resultado`. Ele atende dois propósitos, gravados
// no state: a conexão do tenant (tela Integrações) e o vínculo da conta do usuário (tela Minha conta, feature
// 016), que segue em `LinkedAccountsService`.
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  OAUTH_BINDING_COOKIE,
  oauthBindingCookiePath,
  type AccountLinkResult,
  type IntegrationProvider,
  type OAuthCallbackQuery,
  type OAuthResult,
  type OAuthStartResponse,
} from "@issue-pilot/contracts";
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
import { LinkedAccountsService } from "./linked-accounts.service.js";
import { clearStatusesAfterSiteChange } from "./status-mappings-site-change.js";
import {
  bindingMatches,
  isAccountLinkState,
  OAuthStateStore,
  type ConsumeResult,
  type OAuthStatePayload,
} from "./oauth-state.store.js";

/** Motivo da recusa do state no log (nunca o state nem o code). */
function rejectionReason(result: Exclude<ConsumeResult, { ok: true }>): string {
  switch (result.reason) {
    case "malformed":
      return "malformado.";
    case "unknown":
      return "desconhecido, expirado ou já usado.";
    case "other_provider":
      return `de outro fornecedor (${result.stateProvider}).`;
  }
}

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

/** Volta do vínculo da conta do usuário (feature 016). */
export interface AccountLinkOutcome {
  accountLink: AccountLinkResult;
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
    private readonly linkedAccounts: LinkedAccountsService,
  ) {}

  async start(auth: UserAuth, provider: IntegrationProvider): Promise<OAuthStartResponse> {
    const { state, stateBinding } = await this.states.create({
      tenantId: auth.tenantId,
      userId: auth.userId,
      provider,
    });
    const authorizeUrl =
      provider === "jira"
        ? this.providers.issueTrackerAuth.authorizationUrl(state)
        : this.providers.gitAuth.installUrl(state);
    return { authorizeUrl, stateBinding };
  }

  /** `Set-Cookie` que apaga o cookie do state (mesmo nome e `Path` que o console gravou). */
  clearBindingCookie(provider: IntegrationProvider): string {
    const secure = this.config.appUrl.startsWith("https:") ? "; Secure" : "";
    const path = oauthBindingCookiePath(this.config.apiUrl, provider);
    return `${OAUTH_BINDING_COOKIE}=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
  }

  /** URL do console para onde o callback redireciona; sem fornecedor reconhecido, sem `fornecedor`. */
  resultUrl(provider: IntegrationProvider | null, result: OAuthResult): string {
    const url = new URL(`${this.config.appUrl}/integracoes`);
    url.searchParams.set("resultado", result);
    if (provider) url.searchParams.set("fornecedor", provider);
    return url.toString();
  }

  /** URL do console para onde o callback redireciona, conforme o propósito do fluxo. */
  outcomeUrl(provider: IntegrationProvider, outcome: CallbackOutcome | AccountLinkOutcome): string {
    return "accountLink" in outcome
      ? this.linkedAccounts.resultUrl(outcome.accountLink)
      : this.resultUrl(provider, outcome.result);
  }

  /** `binding`: valor do cookie `ip_oauth_binding` que o navegador mandou. */
  async callback(
    provider: IntegrationProvider,
    query: Partial<OAuthCallbackQuery>,
    binding: string | undefined,
  ): Promise<CallbackOutcome | AccountLinkOutcome> {
    // O state é consumido antes de tudo (inclusive no cancelamento e com o cookie errado): não serve para
    // uma segunda tentativa, e o link enviado a outra pessoa fica inutilizado no primeiro uso.
    if (!query.state) return { result: "erro" };
    // Sem o conteúdo do state, só o prefixo diz de que tela a pessoa veio (quem vincula a própria conta pode
    // não ter acesso a Integrações).
    const refused = isAccountLinkState(query.state)
      ? ({ accountLink: "erro" } as const)
      : ({ result: "erro" } as const);
    const consumed = await this.states.consume(query.state, provider);
    if (!consumed.ok) {
      this.logger.warn(`State recusado no callback de ${provider}: ${rejectionReason(consumed)}`);
      return refused;
    }
    const state = consumed.payload;
    if (!bindingMatches(query.state!, binding)) {
      this.logger.warn(`Callback de ${provider} sem o cookie do state ou com outro cookie.`);
      return refused;
    }
    if (state.purpose === "account_link") {
      return { accountLink: await this.linkedAccounts.complete(state, query) };
    }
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
      // A Atlassian lista todos os sites já autorizados pela conta: na reconexão vale o já conectado, e a
      // reconexão nunca troca de site (sem ele na lista → outro_site, terceira revisão); com vários e nenhum
      // conectado, não dá para saber qual a pessoa escolheu (spec 002 › Decisões). Integração desconectada
      // não conta como site conectado (segunda revisão).
      const connectedSiteId =
        previous && previous.status !== "disconnected" ? previous.externalAccountId : null;
      const choice = chooseIssueTrackerSite(
        sites.map((s) => s.id),
        connectedSiteId,
      );
      if ("none" in choice) return { noSite: true as const };
      if ("ambiguous" in choice) return { ambiguous: true as const };
      if ("otherSite" in choice) return { otherSite: true as const };
      const site = sites.find((s) => s.id === choice.siteId)!;
      // Trocar de site desconectando antes: o desconectar mantém o último site na linha, e os status do
      // mapeamento desse site são limpos na mesma transação (terceira revisão).
      const siteChanged =
        previous?.status === "disconnected" &&
        previous.externalAccountId !== null &&
        previous.externalAccountId !== site.id;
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
      if (siteChanged) await clearStatusesAfterSiteChange(tx, state.tenantId, state.userId);
      return {
        integrationId: row.id,
        siteChanged,
        staleWebhookIds: previous?.webhookExternalIds ?? [],
      };
    });
    if (!saved || "noSite" in saved) return { result: "erro" };
    if ("ambiguous" in saved) return { result: "varios_sites" };
    if ("otherSite" in saved) return { result: "outro_site" };

    // Depois do commit: registra o webhook se já houver projeto mapeado. Falhar aqui não desfaz a conexão e a
    // 002 não tenta de novo (o job diário só renova webhooks existentes): a reconciliação fica com a feature
    // 003, que muda o conjunto de projetos mapeados (spec 002 › Decisões, segunda revisão).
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
      // Com escopos faltando, `escopos` tem prioridade sobre `site_trocado` (a limpeza acontece igual).
      result: missing.length > 0 ? "escopos" : saved.siteChanged ? "site_trocado" : "conectado",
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

    let saved: { integrationId: string; previousInstallationId: string | null } | null;
    try {
      saved = await this.db.withTenant(state.tenantId, async (tx) => {
        if (!(await initiatorStillAllowed(tx, state))) return null;
        // Trocar de instalação: a anterior (se ainda conectada aqui) é desinstalada depois do commit.
        const previous = await integrationsRepo.findIntegrationByProvider(tx, "github");
        const previousInstallationId =
          previous &&
          previous.status !== "disconnected" &&
          previous.externalAccountId !== installation.id
            ? previous.externalAccountId
            : null;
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
        return { integrationId: row.id, previousInstallationId };
      });
    } catch (error) {
      // A instalação já roteia os webhooks de outro tenant (ADR-0008): recusa sem gravar nada.
      if (isUniqueViolation(error, "integrations_github_installation_key")) {
        return { result: "instalacao_em_uso" };
      }
      throw error;
    }
    if (!saved) return { result: "erro" };
    if (saved.previousInstallationId) await this.uninstallReplaced(saved.previousInstallationId);
    return {
      result: missing.length > 0 ? "escopos" : "conectado",
      integrationId: saved.integrationId,
      tenantId: state.tenantId,
    };
  }

  /**
   * Instalação trocada por outra (spec 002 › Decisões, segunda revisão): desinstala a anterior em melhor
   * esforço, como no desconectar. Já removida no GitHub segue; outra falha só é logada pelo `code`.
   */
  private async uninstallReplaced(installationId: string): Promise<void> {
    try {
      await this.providers.gitAuth.uninstall(installationId);
    } catch (error) {
      if (isIntegrationError(error, "not_found")) return;
      this.logger.warn(
        `Desinstalação da instalação anterior do GitHub falhou: ${isIntegrationError(error) ? error.code : "erro"}`,
      );
    }
  }
}
