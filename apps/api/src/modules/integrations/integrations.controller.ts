import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Redirect,
} from "@nestjs/common";
import {
  integrationProviderSchema,
  oauthCallbackQuerySchema,
  type Integration,
  type IntegrationProvider,
} from "@issue-pilot/contracts";
import { integrationsRepo, type DbClient } from "@issue-pilot/db";
import { CurrentAuth, Public, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { DB_CLIENT } from "../../infra/tokens.js";
import { IntegrationAdminService } from "./integration-admin.service.js";
import { IntegrationConnectionService } from "./integration-connection.service.js";
import { toIntegration } from "./mappers.js";

const providerParam = new ZodPipe(integrationProviderSchema);

@Controller("integrations")
export class IntegrationsController {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    private readonly connection: IntegrationConnectionService,
    private readonly admin: IntegrationAdminService,
  ) {}

  /** GET /integrations (listIntegrations): sem credenciais. */
  @Get()
  async list(@CurrentAuth() auth: UserAuth): Promise<{ data: Integration[] }> {
    const rows = await this.db.withTenant(auth.tenantId, (tx) =>
      integrationsRepo.listIntegrationViews(tx),
    );
    return { data: rows.map(toIntegration) };
  }

  /** POST /integrations/{provider}/oauth/start (startIntegrationOAuth). */
  @Post(":provider/oauth/start")
  @HttpCode(200)
  @RequirePermission("integrations.manage")
  async start(
    @CurrentAuth() auth: UserAuth,
    @Param("provider", providerParam) provider: IntegrationProvider,
  ): Promise<{ authorizeUrl: string }> {
    return { authorizeUrl: await this.connection.start(auth, provider) };
  }

  /**
   * GET /integrations/{provider}/oauth/callback (integrationOAuthCallback): público (o navegador volta do
   * fornecedor sem o token do console); a autorização vem do state. Sempre redireciona ao console.
   */
  @Get(":provider/oauth/callback")
  @Public()
  @Redirect()
  async callback(
    @Param("provider") rawProvider: string,
    @Query() rawQuery: Record<string, unknown>,
  ): Promise<{ url: string; statusCode: number }> {
    const provider = integrationProviderSchema.safeParse(rawProvider);
    const fallback: IntegrationProvider = provider.success ? provider.data : "jira";
    const query = oauthCallbackQuerySchema.safeParse(rawQuery);
    const outcome =
      provider.success && query.success
        ? await this.connection.callback(provider.data, query.data)
        : { result: "erro" as const };
    return { url: this.connection.resultUrl(fallback, outcome.result), statusCode: 302 };
  }

  /** POST /integrations/{integrationId}/test (testIntegration). */
  @Post(":integrationId/test")
  @HttpCode(200)
  @RequirePermission("integrations.manage")
  test(
    @CurrentAuth() auth: UserAuth,
    @Param("integrationId", uuidParam) integrationId: string,
  ): Promise<Integration> {
    return this.admin.test(auth, integrationId);
  }

  /** DELETE /integrations/{integrationId} (disconnectIntegration). */
  @Delete(":integrationId")
  @HttpCode(204)
  @RequirePermission("integrations.manage")
  disconnect(
    @CurrentAuth() auth: UserAuth,
    @Param("integrationId", uuidParam) integrationId: string,
  ): Promise<void> {
    return this.admin.disconnect(auth, integrationId);
  }
}
