import { createParamDecorator, SetMetadata, type ExecutionContext } from "@nestjs/common";
import type { Permission } from "@issue-pilot/domain";
import type { AuthenticatedRequest, UserAuth } from "./auth.types.js";

export const PUBLIC_KEY = "auth:public";
export const PLATFORM_KEY = "auth:platform";
export const PERMISSION_KEY = "auth:permission";

/** Rota sem autenticação (só o health check). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/** Rota /platform/*: aceita só o PLATFORM_ADMIN_TOKEN. */
export const PlatformOnly = () => SetMetadata(PLATFORM_KEY, true);

export interface PermissionRequirement {
  permission: Permission;
  /** Parâmetro de rota com o id do projeto (permissão com escopo de projeto). */
  projectParam?: string;
}

/** Permissão exigida pela rota (`x-permission` do contrato). */
export const RequirePermission = (
  permission: Permission,
  options: { projectParam?: string } = {},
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
