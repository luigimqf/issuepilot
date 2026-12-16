import { Inject, Injectable } from "@nestjs/common";
import type { Me, Role, Tenant, TenantSettingsInput } from "@issue-pilot/contracts";
import { appendEvent, identityRepo, type DbClient } from "@issue-pilot/db";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, DB_CLIENT } from "../../infra/tokens.js";
import { toRole, toTenant, toUser } from "./mappers.js";

const LAST_LOGIN_REFRESH_MS = 60 * 60 * 1000;

@Injectable()
export class TenantService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** GET /me. O console chama ao abrir: registra o último acesso (no máximo uma vez por hora). */
  async me(auth: UserAuth): Promise<Me> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      let user = auth.user;
      const last = user.lastLoginAt?.getTime() ?? 0;
      if (Date.now() - last > LAST_LOGIN_REFRESH_MS) {
        user = (await identityRepo.updateUser(tx, user.id, { lastLoginAt: new Date() })) ?? user;
      }
      const assignments = await identityRepo.listAssignmentsForUsers(tx, [user.id]);
      return {
        user: toUser(user, assignments),
        tenant: toTenant(auth.tenant),
        permissions: auth.permissions,
        consoleUrl: this.config.appUrl,
      };
    });
  }

  getTenant(auth: UserAuth): Tenant {
    return toTenant(auth.tenant);
  }

  /** PATCH /tenant: só grava (e audita) o que mudou. */
  async updateSettings(auth: UserAuth, input: TenantSettingsInput): Promise<Tenant> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await identityRepo.getTenant(tx, auth.tenantId);
      if (!current) throw new Error("Tenant da sessão não encontrado.");
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const key of ["gateIterationLimit", "scopeChangeApprover", "onboardingStep"] as const) {
        const next = input[key];
        if (next !== undefined && next !== current[key])
          changes[key] = { from: current[key], to: next };
      }
      if (Object.keys(changes).length === 0) return toTenant(current);

      const updated = await identityRepo.updateTenantSettings(tx, auth.tenantId, input);
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "tenant.settings_updated",
        actorType: "user",
        actorId: auth.userId,
        payload: { changes },
      });
      return toTenant(updated);
    });
  }

  async listRoles(auth: UserAuth): Promise<Role[]> {
    return this.db.withTenant(auth.tenantId, async (tx) =>
      (await identityRepo.listRoles(tx)).map(toRole),
    );
  }
}
