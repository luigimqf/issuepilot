import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Logger,
  Param,
  Post,
  Query,
  Redirect,
  Req,
  Res,
} from "@nestjs/common";
import {
  integrationProviderSchema,
  OAUTH_BINDING_COOKIE,
  oauthCallbackQuerySchema,
  type Integration,
  type IntegrationProvider,
  type OAuthStartResponse,
} from "@issue-pilot/contracts";
import { integrationsRepo, type DbClient } from "@issue-pilot/db";
import { CurrentAuth, Public, RequirePermission } from "../../common/guards/decorators.js";
import { readCookie } from "../../common/http/cookies.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { DB_CLIENT } from "../../infra/tokens.js";
import { IntegrationAdminService } from "./integration-admin.service.js";
import { IntegrationConnectionService } from "./integration-connection.service.js";
import { toIntegration } from "./mappers.js";

const providerParam = new ZodPipe(integrationProviderSchema);

/** O mínimo do request/response do Express que o callback usa. */
interface CallbackRequest {
  headers: { cookie?: string };
}
interface CallbackResponse {
  setHeader(name: string, value: string): unknown;
}

@Controller("integrations")
export class IntegrationsController {
  private readonly logger = new Logger(IntegrationsController.name);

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
  ): Promise<OAuthStartResponse> {
    return this.connection.start(auth, provider);
  }

  /**
   * GET /integrations/{provider}/oauth/callback (integrationOAuthCallback): público (o navegador volta do
   * fornecedor sem o token do console); a autorização vem do state e do cookie `ip_oauth_binding` gravado
   * pelo console ao iniciar. Sempre redireciona ao console e apaga o cookie.
   */
  @Get(":provider/oauth/callback")
  @Public()
  @Redirect()
  async callback(
    @Param("provider") rawProvider: string,
    @Query() rawQuery: Record<string, unknown>,
    @Req() req: CallbackRequest,
    @Res({ passthrough: true }) res: CallbackResponse,
  ): Promise<{ url: string; statusCode: number }> {
    const provider = integrationProviderSchema.safeParse(rawProvider);
    if (!provider.success) {
      // Ex.: Callback URL do app configurada com outro caminho. Sem fornecedor reconhecido, a tela mostra o
      // texto genérico (não chama de Jira o que não é).
      this.logger.warn(
        `Callback com fornecedor desconhecido no caminho: ${JSON.stringify(rawProvider.slice(0, 32))}.`,
      );
      return { url: this.connection.resultUrl(null, "erro"), statusCode: 302 };
    }
    res.setHeader("Set-Cookie", this.connection.clearBindingCookie(provider.data));
    const query = oauthCallbackQuerySchema.safeParse(rawQuery);
    if (!query.success) {
      this.logger.warn(`Callback de ${provider.data} sem state ou com parâmetros inválidos.`);
      return { url: this.connection.resultUrl(provider.data, "erro"), statusCode: 302 };
    }
    const binding = readCookie(req.headers.cookie, OAUTH_BINDING_COOKIE);
    const outcome = await this.connection.callback(provider.data, query.data, binding);
    return { url: this.connection.resultUrl(provider.data, outcome.result), statusCode: 302 };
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
