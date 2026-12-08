import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { CLI_TOKEN_PREFIX, type CliToken, type CliTokenIssued } from "@issue-pilot/contracts";
import { appendEvent, cliTokensRepo, identityRepo, type DbClient, type Tx } from "@issue-pilot/db";
import { can, nextCliTokenExpiry, type CliTokenRevokeReason } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import { actorOf, type EventActor } from "../../common/guards/actor.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, DB_CLIENT } from "../../infra/tokens.js";
import { toCliToken, toTenant, toUser } from "./mappers.js";
import { UserLifecycleHooks } from "./user-lifecycle.hooks.js";

/** Hash guardado em `cli_tokens.token_hash`: o token em si só existe na resposta da emissão. */
export const hashCliToken = (token: string): Buffer => createHash("sha256").update(token).digest();

/** Tokens de CLI (ADR-0005): emissão, listagem e revogação, sempre com o evento na mesma transação. */
@Injectable()
export class CliTokenService implements OnModuleInit {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly lifecycle: UserLifecycleHooks,
  ) {}

  /** Desativar um usuário revoga todos os tokens dele, na transação da desativação. */
  onModuleInit(): void {
    this.lifecycle.register({
      onUserDeactivated: async (tx, ctx, actor) => {
        const ids = await cliTokensRepo.revokeAllForUser(tx, ctx.userId, new Date());
        for (const id of ids) {
          await this.appendRevoked(tx, ctx.tenantId, actor, id, "user_deactivated", ctx.userId);
        }
      },
    });
  }

  /**
   * GET /cli/tokens: os tokens ativos do próprio usuário ou, com `users.manage` no tenant inteiro, os de
   * outra pessoa do tenant.
   */
  async list(auth: UserAuth, userId?: string): Promise<CliToken[]> {
    const target = userId ?? auth.userId;
    if (target !== auth.userId && !can(auth.permissions, "users.manage"))
      throw ApiError.forbidden();
    return this.db.withTenant(auth.tenantId, async (tx) => {
      if (target !== auth.userId && !(await identityRepo.findUserById(tx, target))) {
        throw ApiError.notFound("Usuário não encontrado.");
      }
      const rows = await cliTokensRepo.listActiveForUser(tx, target, new Date());
      return rows.map(toCliToken);
    });
  }

  /** DELETE /cli/tokens/{tokenId}: o próprio token, ou o de qualquer pessoa com `users.manage`. */
  async revoke(auth: UserAuth, tokenId: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const token = await cliTokensRepo.findById(tx, tokenId);
      if (!token) throw ApiError.notFound("Dispositivo não encontrado.");
      const own = token.userId === auth.userId;
      if (!own && !can(auth.permissions, "users.manage")) throw ApiError.forbidden();
      // Já revogado: nada muda e nenhum evento novo.
      const revoked = await cliTokensRepo.revoke(tx, tokenId, new Date());
      if (!revoked) return;
      await this.appendRevoked(
        tx,
        auth.tenantId,
        actorOf(auth),
        tokenId,
        own ? "self" : "admin",
        token.userId,
      );
    });
  }

  /** O rótulo da máquina (hostname) e o token nunca vão para o evento. */
  private async appendRevoked(
    tx: Tx,
    tenantId: string,
    actor: EventActor,
    cliTokenId: string,
    reason: CliTokenRevokeReason,
    userId: string,
  ): Promise<void> {
    await appendEvent(tx, {
      tenantId,
      eventType: "cli_token.revoked",
      ...actor,
      payload: { cliTokenId, reason, userId },
    });
  }

  /**
   * Emite o token do device flow confirmado. Nulo se, depois da confirmação, o tenant foi suspenso ou o
   * usuário desativado.
   */
  async issue(input: {
    tenantId: string;
    userId: string;
    label: string;
    pluginVersion: string;
  }): Promise<CliTokenIssued | null> {
    const token = `${CLI_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const now = new Date();
    return this.db.withTenant(input.tenantId, async (tx) => {
      const tenant = await identityRepo.getTenant(tx, input.tenantId);
      const user = await identityRepo.findUserById(tx, input.userId);
      if (!tenant || tenant.status !== "active" || !user || user.status !== "active") return null;

      const row = await cliTokensRepo.insertToken(tx, {
        id: uuidv7(),
        tenantId: input.tenantId,
        userId: input.userId,
        tokenHash: hashCliToken(token),
        label: input.label,
        pluginVersion: input.pluginVersion,
        expiresAt: nextCliTokenExpiry(now, this.config.cli.tokenTtlDays),
      });
      // O rótulo da máquina (hostname) não vai para o evento.
      await appendEvent(tx, {
        tenantId: input.tenantId,
        eventType: "cli_token.issued",
        actorType: "user",
        actorId: input.userId,
        payload: { cliTokenId: row.id, userId: input.userId },
      });
      return { ...toCliToken(row), token, tenant: toTenant(tenant), user: toUser(user) };
    });
  }
}
