import type { TenantRow, UserRow } from "@issue-pilot/db";
import type { EffectivePermission } from "@issue-pilot/domain";

/** Usuário de um tenant autenticado pela sessão do console (e, na feature 007, pelo token de CLI). */
export interface UserAuth {
  kind: "user";
  tenantId: string;
  userId: string;
  tenant: TenantRow;
  user: UserRow;
  permissions: EffectivePermission[];
}

/** Platform Admin autenticado pelo PLATFORM_ADMIN_TOKEN (só rotas /platform/*). */
export interface PlatformAuth {
  kind: "platform";
}

export type RequestAuth = UserAuth | PlatformAuth;

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  params: Record<string, string>;
  auth?: RequestAuth;
}
