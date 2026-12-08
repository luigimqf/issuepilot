import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  CLI_MESSAGES,
  USER_CODE_PATTERN,
  type CliTokenIssued,
  type DeviceAuthorization,
  type DeviceAuthorizationInput,
  type DeviceAuthorizationPreview,
} from "@issue-pilot/contracts";
import type { DbClient } from "@issue-pilot/db";
import { formatUserCode } from "@issue-pilot/domain";
import type { Redis } from "ioredis";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { RateLimiter } from "../../common/rate-limit/rate-limiter.js";
import type { AppConfig } from "../../config.js";
import { APP_CONFIG, DB_CLIENT, REDIS } from "../../infra/tokens.js";
import { CliTokenService } from "./cli-token.service.js";

/** O que fica no Redis por código (nunca o `deviceCode`: a chave é o hash dele). */
interface DeviceRecord {
  userCode: string;
  clientLabel: string;
  pluginVersion: string;
  expiresAt: string;
  status: "pending" | "approved";
  /** Preenchidos na confirmação: a empresa escolhida e o usuário da pessoa nela. */
  tenantId?: string;
  userId?: string;
}

const USER_CODE = new RegExp(USER_CODE_PATTERN);
const deviceKey = (hash: string) => `cli:device:${hash}`;
const userCodeKey = (userCode: string) => `cli:usercode:${userCode}`;
const pollKey = (hash: string) => `cli:poll:${hash}`;

/** Troca o valor só se ele ainda é o que foi lido, mantendo o TTL (confirmação concorrente). */
const REPLACE_IF_UNCHANGED = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
  return 1
end
return 0`;

/** Apaga o código só se ele ainda é o que foi lido (duas trocas ao mesmo tempo: só uma leva o token). */
const DELETE_IF_UNCHANGED = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1], KEYS[2])
  return 1
end
return 0`;

/**
 * Device flow do CLI (RFC 8628, ADR-0005). Os códigos são efêmeros e vivem só no Redis
 * (`CLI_DEVICE_CODE_TTL_SECONDS`); o token emitido na troca é do `CliTokenService`.
 */
@Injectable()
export class DeviceFlowService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly limiter: RateLimiter,
    private readonly tokens: CliTokenService,
  ) {}

  /** POST /cli/device-authorizations. */
  async start(input: DeviceAuthorizationInput, ip: string): Promise<DeviceAuthorization> {
    await this.limiter.hit("device-start", ip, this.config.rateLimits.deviceFlowPerIpPerMinute);

    const ttl = this.config.cli.deviceCodeTtlSeconds;
    const deviceCode = randomBytes(32).toString("base64url");
    const hash = hashOf(deviceCode);
    const userCode = await this.reserveUserCode(hash, ttl);
    const record: DeviceRecord = {
      userCode,
      clientLabel: input.clientLabel,
      pluginVersion: input.pluginVersion,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
      status: "pending",
    };
    await this.io(() => this.redis.set(deviceKey(hash), JSON.stringify(record), "EX", ttl));

    const verificationUri = `${this.config.appUrl}/cli/ativar`;
    return {
      deviceCode,
      userCode,
      verificationUri,
      verificationUriComplete: `${verificationUri}?code=${userCode}`,
      expiresIn: ttl,
      interval: this.config.cli.pollIntervalSeconds,
    };
  }

  /** GET /cli/device-authorizations/{userCode}. */
  async preview(auth: UserAuth, userCode: string): Promise<DeviceAuthorizationPreview> {
    const { record } = await this.pendingByUserCode(auth, userCode);
    const tenants = await this.db.listTenantsForWorkosUser(auth.user.workosUserId);
    return {
      userCode: record.userCode,
      clientLabel: record.clientLabel,
      pluginVersion: record.pluginVersion,
      expiresAt: record.expiresAt,
      tenants: tenants.map((t) => ({
        id: t.tenantId,
        name: t.name,
        current: t.tenantId === auth.tenantId,
      })),
    };
  }

  /** POST /cli/device-authorizations/{userCode}/approve. */
  async approve(auth: UserAuth, userCode: string, tenantId?: string): Promise<void> {
    const { hash, raw, record } = await this.pendingByUserCode(auth, userCode);
    const tenants = await this.db.listTenantsForWorkosUser(auth.user.workosUserId);
    const chosen = tenants.find((t) => t.tenantId === (tenantId ?? auth.tenantId));
    if (!chosen) throw ApiError.forbidden(CLI_MESSAGES.tenantNotAllowed);

    const approved: DeviceRecord = {
      ...record,
      status: "approved",
      tenantId: chosen.tenantId,
      userId: chosen.userId,
    };
    const replaced = await this.io(() =>
      this.redis.eval(REPLACE_IF_UNCHANGED, 1, deviceKey(hash), raw, JSON.stringify(approved)),
    );
    if (replaced !== 1) {
      // Outra confirmação chegou antes, ou o código venceu entre a leitura e a gravação.
      const current = await this.read(hash);
      if (current) throw alreadyApproved();
      throw invalidUserCode();
    }
  }

  /** POST /cli/tokens. */
  async exchange(deviceCode: string, ip: string): Promise<CliTokenIssued> {
    const hash = hashOf(deviceCode);
    const raw = await this.io(() => this.redis.get(deviceKey(hash)));
    if (!raw) {
      // Código desconhecido ou vencido: conta no limite por IP (adivinhação de códigos).
      await this.limiter.hit("device-unknown", ip, this.config.rateLimits.deviceFlowPerIpPerMinute);
      throw expiredDeviceCode();
    }
    const record = JSON.parse(raw) as DeviceRecord;

    if (record.status === "pending") {
      const interval = this.config.cli.pollIntervalSeconds;
      if (interval > 0) {
        const first = await this.io(() => this.redis.set(pollKey(hash), "1", "EX", interval, "NX"));
        if (first === null)
          throw ApiError.validation(CLI_MESSAGES.slowDown, undefined, "SLOW_DOWN");
      }
      throw ApiError.validation(
        CLI_MESSAGES.authorizationPending,
        undefined,
        "AUTHORIZATION_PENDING",
      );
    }

    const consumed = await this.io(() =>
      this.redis.eval(DELETE_IF_UNCHANGED, 2, deviceKey(hash), userCodeKey(record.userCode), raw),
    );
    if (consumed !== 1) throw expiredDeviceCode();

    const issued = await this.tokens.issue({
      tenantId: record.tenantId!,
      userId: record.userId!,
      label: record.clientLabel,
      pluginVersion: record.pluginVersion,
    });
    // Tenant suspenso ou usuário desativado depois da confirmação: nenhum token.
    if (!issued) throw expiredDeviceCode();
    return issued;
  }

  /** Código pendente pelo `userCode` (console). Conta no limite por usuário: adivinhação de códigos. */
  private async pendingByUserCode(
    auth: UserAuth,
    userCode: string,
  ): Promise<{ hash: string; raw: string; record: DeviceRecord }> {
    await this.limiter.hit(
      "device-approval",
      auth.user.workosUserId,
      this.config.rateLimits.deviceApprovalPerUserPerMinute,
    );
    if (!USER_CODE.test(userCode)) throw invalidUserCode();
    const hash = await this.io(() => this.redis.get(userCodeKey(userCode)));
    const raw = hash ? await this.io(() => this.redis.get(deviceKey(hash))) : null;
    if (!hash || !raw) throw invalidUserCode();
    const record = JSON.parse(raw) as DeviceRecord;
    if (record.status !== "pending") throw alreadyApproved();
    return { hash, raw, record };
  }

  private async read(hash: string): Promise<DeviceRecord | null> {
    const raw = await this.io(() => this.redis.get(deviceKey(hash)));
    return raw ? (JSON.parse(raw) as DeviceRecord) : null;
  }

  /** Reserva um código de usuário livre (colisão é rara: 31^8 combinações, 10 minutos de vida). */
  private async reserveUserCode(hash: string, ttl: number): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const userCode = formatUserCode(randomBytes(8));
      const reserved = await this.io(() =>
        this.redis.set(userCodeKey(userCode), hash, "EX", ttl, "NX"),
      );
      if (reserved === "OK") return userCode;
    }
    throw ApiError.serviceUnavailable();
  }

  /** O device flow depende do Redis: fora do ar, 503 (o login pode ser repetido). */
  private async io<T>(command: () => Promise<T>): Promise<T> {
    try {
      return await command();
    } catch {
      throw ApiError.serviceUnavailable();
    }
  }
}

const hashOf = (deviceCode: string) => createHash("sha256").update(deviceCode).digest("hex");
const invalidUserCode = () => ApiError.notFound(CLI_MESSAGES.invalidUserCode);
const alreadyApproved = () => new ApiError(410, "EXPIRED_TOKEN", CLI_MESSAGES.alreadyApproved);
const expiredDeviceCode = () =>
  ApiError.validation(CLI_MESSAGES.expiredDeviceCode, undefined, "EXPIRED_TOKEN");
