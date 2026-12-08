import type { TenantRow, UserRow } from "@issue-pilot/db";
import type { AgentName, EffectivePermission } from "@issue-pilot/domain";

/** Usuário de um tenant autenticado pela sessão do console ou pelo token de CLI (feature 007). */
export interface UserAuth {
  kind: "user";
  /** Credencial usada: sessão do console (WorkOS) ou token de CLI (MCP server). */
  via: "session" | "cli";
  /** Token de CLI da requisição (`via: "cli"`). */
  cliTokenId?: string;
  /** Agente do plugin que fez a chamada (header `X-Issue-Pilot-Agent`); o dev é o `userId`. */
  agent?: AgentName;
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
  /** IP do cliente (com `trust proxy` configurado em `configureApp`). */
  ip?: string;
  socket?: { remoteAddress?: string };
  auth?: RequestAuth;
}
