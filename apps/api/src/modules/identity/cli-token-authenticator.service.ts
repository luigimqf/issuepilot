import { Inject, Injectable } from "@nestjs/common";
import { CLI_MESSAGES } from "@issue-pilot/contracts";
import { cliTokensRepo, identityRepo, type DbClient } from "@issue-pilot/db";
import { cliTokenState, nextCliTokenExpiry, shouldRenewCliToken } from "@issue-pilot/domain";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { RateLimiter } from "../../common/rate-limit/rate-limiter.js";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, DB_CLIENT } from "../../infra/tokens.js";
import { hashCliToken } from "./cli-token.service.js";
import { effectivePermissionsOf } from "./identity-resolver.service.js";

const revoked = () => ApiError.cliToken("TOKEN_REVOKED", CLI_MESSAGES.tokenRevoked);

/**
 * Do token de CLI ao usuário do tenant: hash → token (SECURITY DEFINER) → estado → tenant e usuário
 * (withTenant) → permissões efetivas. O resultado é o mesmo `UserAuth` da sessão do console: mesmas rotas,
 * mesmas permissões. O valor do token nunca é logado nem devolvido.
 */
@Injectable()
export class CliTokenAuthenticator {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly limiter: RateLimiter,
  ) {}

  async authenticate(token: string): Promise<UserAuth> {
    const lookup = await this.db.findCliTokenByHash(hashCliToken(token));
    if (!lookup) throw ApiError.unauthorized(CLI_MESSAGES.invalidToken);

    const now = new Date();
    const state = cliTokenState(lookup, now);
    if (state === "revoked") throw revoked();
    if (state === "expired") throw ApiError.cliToken("TOKEN_EXPIRED", CLI_MESSAGES.tokenExpired);

    await this.limiter.hit("cli-token", lookup.id, this.config.rateLimits.perTokenPerMinute);

    const { tenantId, userId } = lookup;
    return this.db.withTenant(tenantId, async (tx) => {
      const tenant = await identityRepo.getTenant(tx, tenantId);
      if (!tenant) throw ApiError.unauthorized(CLI_MESSAGES.invalidToken);
      if (tenant.status === "suspended") throw ApiError.tenantSuspended();
      // Desativar o usuário revoga os tokens dele; esta checagem cobre uma desativação fora desse caminho.
      const user = await identityRepo.findUserById(tx, userId);
      if (!user || user.status !== "active") throw revoked();

      const row = await cliTokensRepo.findById(tx, lookup.id);
      if (!row || row.revokedAt) throw revoked();
      if (shouldRenewCliToken(row.lastUsedAt, now)) {
        await cliTokensRepo.touch(tx, row.id, {
          lastUsedAt: now,
          expiresAt: nextCliTokenExpiry(now, this.config.cli.tokenTtlDays),
        });
      }

      const permissions = await effectivePermissionsOf(tx, tenant, userId);
      return {
        kind: "user",
        via: "cli",
        cliTokenId: row.id,
        tenantId,
        userId,
        tenant,
        user,
        permissions,
      };
    });
  }
}
