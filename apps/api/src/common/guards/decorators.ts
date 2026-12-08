import { createParamDecorator, SetMetadata, type ExecutionContext } from "@nestjs/common";
import type { Permission } from "@issue-pilot/domain";
import type { AuthenticatedRequest, UserAuth } from "./auth.types.js";

export const PUBLIC_KEY = "auth:public";
export const PLATFORM_KEY = "auth:platform";
export const PERMISSION_KEY = "auth:permission";
export const CONSOLE_ONLY_KEY = "auth:console-only";

/** Rota sem autenticação (só o health check). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/** Rota /platform/*: aceita só o PLATFORM_ADMIN_TOKEN. */
export const PlatformOnly = () => SetMetadata(PLATFORM_KEY, true);

/**
 * Rota que só a sessão do console pode chamar (ex. confirmar o código do device flow): com token de CLI,
 * 403. Um token de CLI não pode emitir outros tokens.
 */
export const ConsoleSessionOnly = () => SetMetadata(CONSOLE_ONLY_KEY, true);

/** IP do cliente da requisição (limite por IP). */
export const ClientIp = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  return request.ip ?? request.socket?.remoteAddress ?? "desconhecido";
});

export interface PermissionRequirement {
  permission: Permission;
  /** Parâmetro de rota com o id do projeto (permissão com escopo de projeto). */
  projectParam?: string;
  /**
   * Basta ter a permissão em algum escopo (tenant inteiro ou qualquer projeto). Para rotas em que o escopo
   * vem do corpo ou do recurso gravado: o guard barra quem não tem a permissão em lugar nenhum (403 antes da
   * validação do corpo) e o service confere o escopo exato.
   */
  anyScope?: boolean;
}

/** Permissão exigida pela rota (`x-permission` do contrato). */
export const RequirePermission = (
  permission: Permission,
  options: { projectParam?: string; anyScope?: boolean } = {},
) => SetMetadata(PERMISSION_KEY, { permission, ...options } satisfies PermissionRequirement);

/** Usuário autenticado da requisição (rotas de tenant). */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): UserAuth => {
    const auth = ctx.switchToHttp().getRequest<AuthenticatedRequest>().auth;
    if (auth?.kind !== "user")
      throw new Error("CurrentAuth usado em rota sem usuário autenticado.");
    return auth;
  },
);
