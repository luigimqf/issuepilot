// Contas externas vinculadas pelo próprio usuário (feature 016, RF-029, ADR-0016). Fica neste módulo, e não em
// `identity`, porque usa o state do OAuth, as credenciais e os adapters das integrações.
// O login no fornecedor prova a posse da conta; o token da integração do tenant confere que ela existe no site.
// O id e o nome da conta são dados pessoais: nunca vão para log nem para evento.
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  LINKED_ACCOUNT_MESSAGES,
  type AccountLinkResult,
  type AccountLinkStart,
  type AccountUnlinkReason,
  type LinkedAccount,
  type LinkedAccountProvider,
  type OAuthCallbackQuery,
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
  isIntegrationError,
  type ExternalAccount,
  type IntegrationProviders,
} from "@issue-pilot/integrations";
import { ApiError } from "../../common/errors/api-error.js";
import { describeForLog } from "../../common/errors/error.filter.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, DB_CLIENT, INTEGRATION_PROVIDERS } from "../../infra/tokens.js";
import { IntegrationCredentialsService } from "./integration-credentials.service.js";
import { OAuthStateStore, type OAuthStatePayload } from "./oauth-state.store.js";
import { integrationUnavailable } from "./provider-messages.js";

@Injectable()
export class LinkedAccountsService {
  private readonly logger = new Logger(LinkedAccountsService.name);

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(INTEGRATION_PROVIDERS) private readonly providers: IntegrationProviders,
    private readonly credentials: IntegrationCredentialsService,
    private readonly states: OAuthStateStore,
  ) {}

  /** GET /me/linked-accounts: um item por fornecedor (hoje, só o Jira). */
  list(auth: UserAuth): Promise<LinkedAccount[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const user = await identityRepo.findUserById(tx, auth.userId);
      const integration = await integrationsRepo.findIntegrationByProvider(tx, "jira");
      const linked = user !== null && user.issueTrackerAccountId !== null;
      return [
        {
          provider: "jira",
          linked,
          accountName: linked ? user.issueTrackerAccountName : null,
          available: integration !== null && integration.status !== "disconnected",
        },
      ];
    });
  }

  /** POST /me/linked-accounts/{provider}/link. */
  async start(auth: UserAuth, provider: LinkedAccountProvider): Promise<AccountLinkStart> {
    const integration = await this.db.withTenant(auth.tenantId, (tx) =>
      integrationsRepo.findIntegrationByProvider(tx, provider),
    );
    if (!integration || integration.status === "disconnected") {
      throw ApiError.conflict(LINKED_ACCOUNT_MESSAGES.trackerNotConnected);
    }
    // Com a integração em erro a conta não poderia ser conferida no site: não manda a pessoa autorizar à toa.
    if (integration.status !== "connected") {
      throw integrationUnavailable(LINKED_ACCOUNT_MESSAGES.results.erro);
    }
    const { state, stateBinding } = await this.states.create({
      tenantId: auth.tenantId,
      userId: auth.userId,
      provider,
      purpose: "account_link",
    });
    return {
      authorizeUrl: this.providers.accountLinkers[provider].authorizationUrl(state),
      stateBinding,
    };
  }

  /** URL do console para onde a volta do fornecedor redireciona. */
  resultUrl(result: AccountLinkResult): string {
    const url = new URL(`${this.config.appUrl}/minha-conta`);
    url.searchParams.set("resultado", result);
    return url.toString();
  }

  /** Conclusão do vínculo, com o state já consumido e conferido com o cookie do navegador. */
  async complete(
    state: OAuthStatePayload,
    query: Partial<OAuthCallbackQuery>,
  ): Promise<AccountLinkResult> {
    if (query.error) return query.error === "access_denied" ? "cancelado" : "erro";
    if (!query.code) return "erro";
    try {
      // Nos até 10 minutos do fluxo, o Jira pode ter sido desconectado ou a pessoa, desativada.
      const integration = await this.db.withTenant(state.tenantId, async (tx) =>
        (await stillActive(tx, state))
          ? integrationsRepo.findIntegrationByProvider(tx, "jira")
          : null,
      );
      if (integration?.status !== "connected") return "erro";

      // Chamadas ao fornecedor fora da transação. O token do usuário não sai do adapter.
      const account = await this.providers.accountLinkers.jira.identify(query.code);
      const tracker = await this.credentials.issueTracker(state.tenantId, integration);
      if (!(await tracker.findUser(account.accountId))) return "outro_site";
      return await this.save(state, account);
    } catch (error) {
      this.logger.error(
        isIntegrationError(error)
          ? `Vínculo da conta do Jira falhou: ${error.code}`
          : describeForLog(error),
      );
      return "erro";
    }
  }

  private async save(
    state: OAuthStatePayload,
    account: ExternalAccount,
  ): Promise<AccountLinkResult> {
    const { tenantId, userId } = state;
    try {
      return await this.db.withTenant(tenantId, async (tx) => {
        const user = await identityRepo.lockUser(tx, userId);
        if (!user || !(await stillActive(tx, state))) return "erro";
        await identityRepo.setTrackerAccount(tx, userId, {
          accountId: account.accountId,
          accountName: account.displayName,
        });
        if (user.issueTrackerAccountId !== account.accountId) {
          if (user.issueTrackerAccountId !== null) await appendUnlinked(tx, state, "replaced");
          await appendEvent(tx, {
            tenantId,
            eventType: "user.issue_tracker_account_linked",
            actorType: "user",
            actorId: userId,
            payload: { userId, provider: "jira" },
          });
        }
        return "vinculada";
      });
    } catch (error) {
      if (isUniqueViolation(error, "users_tracker_account_key")) return "em_uso";
      throw error;
    }
  }

  /** DELETE /me/linked-accounts/{provider}: a pessoa sai também do vínculo automático por e-mail (P10). */
  async unlink(auth: UserAuth, _provider: LinkedAccountProvider): Promise<void> {
    const { tenantId, userId } = auth;
    await this.db.withTenant(tenantId, async (tx) => {
      const user = await identityRepo.lockUser(tx, userId);
      if (!user || user.issueTrackerAccountId === null) return;
      await identityRepo.clearTrackerAccount(tx, userId, { disableAutoLink: true });
      await appendUnlinked(tx, { tenantId, userId }, "self");
    });
  }
}

async function stillActive(tx: Tx, state: OAuthStatePayload): Promise<boolean> {
  const tenant = await identityRepo.getTenant(tx, state.tenantId);
  const user = await identityRepo.findUserById(tx, state.userId);
  return tenant?.status === "active" && user?.status === "active";
}

function appendUnlinked(
  tx: Tx,
  { tenantId, userId }: { tenantId: string; userId: string },
  reason: AccountUnlinkReason,
) {
  return appendEvent(tx, {
    tenantId,
    eventType: "user.issue_tracker_account_unlinked",
    actorType: "user",
    actorId: userId,
    payload: { userId, provider: "jira", reason },
  });
}
