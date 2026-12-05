// Acesso aos fornecedores com as credenciais da integração. O token do Jira é renovado sob demanda pelo
// caminho comum à API e ao worker (`jiraAccessTokenFor` + `integrationsRepo.credentialStore`): trava a linha
// (`SELECT ... FOR UPDATE`) antes de renovar, porque o refresh token da Atlassian é rotativo.
import { Inject, Injectable } from "@nestjs/common";
import { integrationsRepo, type DbClient, type IntegrationRow } from "@issue-pilot/db";
import {
  jiraAccessTokenFor,
  type CredentialVault,
  type GitProvider,
  type IntegrationProviders,
  type IssueTrackerProvider,
} from "@issue-pilot/integrations";
import { CREDENTIAL_VAULT, DB_CLIENT, INTEGRATION_PROVIDERS } from "../../infra/tokens.js";

@Injectable()
export class IntegrationCredentialsService {
  /** Relógio injetável nos testes. */
  now: () => Date = () => new Date();

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(INTEGRATION_PROVIDERS) private readonly providers: IntegrationProviders,
    @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
  ) {}

  /** Issue tracker da integração com um token válido (renovado se preciso). */
  async issueTracker(
    tenantId: string,
    integration: Pick<IntegrationRow, "id" | "externalAccountId">,
  ): Promise<IssueTrackerProvider> {
    const accessToken = await this.jiraAccessToken(tenantId, integration.id);
    return this.providers.issueTracker.create({
      siteId: integration.externalAccountId,
      accessToken,
    });
  }

  git(integration: IntegrationRow): GitProvider {
    return this.providers.git.create({ installationId: integration.externalAccountId });
  }

  jiraAccessToken(tenantId: string, integrationId: string): Promise<string> {
    return jiraAccessTokenFor(
      {
        store: integrationsRepo.credentialStore(this.db),
        vault: this.vault,
        auth: this.providers.issueTrackerAuth,
        now: this.now,
      },
      tenantId,
      integrationId,
    );
  }
}
