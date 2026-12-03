import { timingSafeEqual } from "node:crypto";
import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { IdentityProvider } from "@issue-pilot/integrations";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, IDENTITY_PROVIDER } from "../../infra/tokens.js";
import { IdentityResolver } from "../../modules/identity/identity-resolver.service.js";
import { ApiError } from "../errors/api-error.js";
import type { AuthenticatedRequest } from "./auth.types.js";
import { PLATFORM_KEY, PUBLIC_KEY } from "./decorators.js";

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
 * - demais rotas: sessão do console via IdentityProvider → tenant → usuário (IdentityResolver).
 *   O token de plataforma nelas → 403 (o Platform Admin não lê dados de negócio).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProvider,
    private readonly resolver: IdentityResolver,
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

    const session = await this.identity.verifySession(token);
    if (!session) throw ApiError.unauthorized("Sessão inválida ou expirada. Faça login de novo.");

    request.auth = await this.resolver.resolve(session);
    return true;
  }
}
