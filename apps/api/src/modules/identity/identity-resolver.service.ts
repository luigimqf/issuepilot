import { Inject, Injectable } from "@nestjs/common";
import {
  identityRepo,
  type AssignmentRow,
  type DbClient,
  type TenantRow,
  type Tx,
} from "@issue-pilot/db";
import {
  PERMISSIONS,
  resolveEffectivePermissions,
  type EffectivePermission,
  type Permission,
  type RoleAssignmentGrant,
} from "@issue-pilot/domain";
import type { IdentitySession } from "@issue-pilot/integrations";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";
import { InvitationAcceptance } from "./invitation-acceptance.service.js";

const KNOWN_PERMISSIONS = new Set<string>(PERMISSIONS);

export function toGrants(assignments: readonly AssignmentRow[]): RoleAssignmentGrant[] {
  return assignments.map((a) => ({
    roleKey: a.roleKey,
    permissions: a.permissions.filter((p): p is Permission => KNOWN_PERMISSIONS.has(p)),
    projectId: a.projectId,
  }));
}

export async function effectivePermissionsOf(
  tx: Tx,
  tenant: TenantRow,
  userId: string,
): Promise<EffectivePermission[]> {
  const assignments = await identityRepo.listAssignmentsForUsers(tx, [userId]);
  return resolveEffectivePermissions(toGrants(assignments), {
    scopeChangeApprover: tenant.scopeChangeApprover,
  });
}

/**
 * Da sessão do provedor de identidade ao usuário do tenant:
 * organização → tenant (SECURITY DEFINER) → usuário (SECURITY DEFINER; no primeiro acesso, aceita o
 * convite pendente) → permissões efetivas (withTenant).
 */
@Injectable()
export class IdentityResolver {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    private readonly invitations: InvitationAcceptance,
  ) {}

  async resolve(session: IdentitySession): Promise<UserAuth> {
    if (!session.organizationId) throw ApiError.noTenant();
    const tenantLookup = await this.db.resolveTenantByWorkosOrg(session.organizationId);
    if (!tenantLookup) throw ApiError.noTenant();
    if (tenantLookup.status === "suspended") {
      throw ApiError.forbidden(
        "O acesso desta empresa está suspenso. Fale com o suporte do issue-pilot.",
      );
    }

    const { tenantId } = tenantLookup;
    const login = await this.db.findUserForLogin(tenantId, session.userId);
    if (login?.status === "deactivated")
      throw ApiError.forbidden("Seu acesso a esta empresa foi desativado.");
    const userId = login?.userId ?? (await this.invitations.acceptOnFirstLogin(tenantId, session));

    return this.db.withTenant(tenantId, async (tx) => {
      const tenant = await identityRepo.getTenant(tx, tenantId);
      const user = await identityRepo.findUserById(tx, userId);
      if (!tenant || !user) throw ApiError.noTenant();
      const permissions = await effectivePermissionsOf(tx, tenant, userId);
      return { kind: "user", tenantId, userId, tenant, user, permissions };
    });
  }
}
