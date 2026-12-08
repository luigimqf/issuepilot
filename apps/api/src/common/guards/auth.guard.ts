import { timingSafeEqual } from "node:crypto";
import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { IdentityProvider } from "@issue-pilot/integrations";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, IDENTITY_PROVIDER } from "../../infra/tokens.js";
import { IdentityResolver } from "../../modules/identity/identity-resolver.service.js";
import { ApiError } from "../errors/api-error.js";
import type { AuthenticatedRequest } from "./auth.types.js";
import { AGENT_HEADER, CLI_MESSAGES, CLI_TOKEN_PREFIX } from "@issue-pilot/contracts";
import { isAgentName } from "@issue-pilot/domain";
import { CliTokenAuthenticator } from "../../modules/identity/cli-token-authenticator.service.js";
import { CONSOLE_ONLY_KEY, PLATFORM_KEY, PUBLIC_KEY } from "./decorators.js";

function bearer(request: AuthenticatedRequest): string | null {
  const header = request.headers.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  const match = value?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Autenticação de toda rota (exceto @Public):
 * - /platform/* (@PlatformOnly): só o PLATFORM_ADMIN_TOKEN; ausente ou inválido → 401.
 * - demais rotas: sessão do console via IdentityProvider → tenant → usuário (IdentityResolver), ou token de
 *   CLI (prefixo `ipcli_`) → tenant → usuário (CliTokenAuthenticator).
 *   O token de plataforma nelas → 403 (o Platform Admin não lê dados de negócio).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProvider,
    private readonly resolver: IdentityResolver,
    private readonly cliTokens: CliTokenAuthenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = bearer(request);
    const platformToken = this.config.platformAdminToken;
    const isPlatformToken = Boolean(token && platformToken && safeEqual(token, platformToken));

    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_KEY, targets)) {
      if (!isPlatformToken) throw ApiError.unauthorized("Token de plataforma inválido.");
      request.auth = { kind: "platform" };
      return true;
    }

    if (!token) throw ApiError.unauthorized();
    if (isPlatformToken)
      throw ApiError.forbidden("O token de plataforma não acessa dados dos tenants.");

    // Token de CLI (MCP server) ou sessão do console: os dois viram o mesmo UserAuth.
    let auth;
    if (token.startsWith(CLI_TOKEN_PREFIX)) {
      auth = await this.cliTokens.authenticate(token);
    } else {
      const session = await this.identity.verifySession(token);
      if (!session) throw ApiError.unauthorized("Sessão inválida ou expirada. Faça login de novo.");
      auth = await this.resolver.resolve(session);
    }

    // Chamada feita por um agente do plugin (só com token de CLI): o evento grava o agente e o dev, dono da
    // credencial. Com a sessão do console o header é ignorado: o ator é sempre o usuário.
    const agentHeader = request.headers[AGENT_HEADER];
    const agent = Array.isArray(agentHeader) ? agentHeader[0] : agentHeader;
    if (agent !== undefined && auth.via === "cli") {
      if (!isAgentName(agent)) throw ApiError.validation(CLI_MESSAGES.invalidAgent);
      auth.agent = agent;
    }

    request.auth = auth;
    this.assertCredentialAllowed(auth.via, targets);
    return true;
  }

  /** Rotas `@ConsoleSessionOnly` recusam o token de CLI. */
  private assertCredentialAllowed(
    via: "session" | "cli",
    targets: Parameters<Reflector["getAllAndOverride"]>[1],
  ): void {
    if (via === "cli" && this.reflector.getAllAndOverride<boolean>(CONSOLE_ONLY_KEY, targets)) {
      throw ApiError.forbidden(CLI_MESSAGES.consoleSessionOnly);
    }
  }
}
