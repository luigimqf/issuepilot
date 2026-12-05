// Acesso ao GitHub conectado do tenant para projetos e repositórios. GitHub ausente ou desconectado → 424
// "Conecte o GitHub para vincular repositórios."; falha do fornecedor → 424 com os textos da 002.
import { Inject, Injectable } from "@nestjs/common";
import { PROJECT_MESSAGES } from "@issue-pilot/contracts";
import { integrationsRepo, type DbClient } from "@issue-pilot/db";
import { isIntegrationError, type GitProvider } from "@issue-pilot/integrations";
import { DB_CLIENT } from "../../infra/tokens.js";
import { IntegrationCredentialsService } from "../integrations/integration-credentials.service.js";
import { integrationUnavailable, providerFailure } from "../integrations/provider-messages.js";

@Injectable()
export class GithubAccessService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    private readonly credentials: IntegrationCredentialsService,
  ) {}

  /** GitProvider da instalação conectada; ausente ou desconectada → 424. */
  async git(tenantId: string): Promise<GitProvider> {
    const integration = await this.db.withTenant(tenantId, (tx) =>
      integrationsRepo.findIntegrationByProvider(tx, "github"),
    );
    if (!integration || integration.status === "disconnected") {
      throw integrationUnavailable(PROJECT_MESSAGES.githubNotConnected);
    }
    return this.credentials.git(integration);
  }

  /** Chamada ao GitHub: erro do adapter vira 424 com o texto certo (a mensagem do adapter não vai à tela). */
  async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (isIntegrationError(error)) throw providerFailure("github", error.code);
      throw error;
    }
  }
}
