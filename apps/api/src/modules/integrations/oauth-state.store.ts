// `state` do OAuth/instalação (proteção contra CSRF e contra ligar a conexão ao tenant errado): aleatório,
// de uso único, válido por 10 minutos e ligado ao tenant, ao usuário e ao fornecedor que iniciaram o fluxo.
// Fica no Redis: `SET NX EX` na criação e `GETDEL` no consumo (atômico: dois callbacks com o mesmo state
// não passam os dois).
import { randomBytes } from "node:crypto";
import type { IntegrationProvider } from "@issue-pilot/contracts";

export const OAUTH_STATE_TTL_SECONDS = 600;
const KEY_PREFIX = "oauth-state:";

export interface OAuthStatePayload {
  tenantId: string;
  userId: string;
  provider: IntegrationProvider;
}

/** O mínimo do ioredis que o store usa (o teste usa o Redis real). */
export interface RedisLike {
  set(key: string, value: string, ex: "EX", seconds: number, nx: "NX"): Promise<"OK" | null>;
  getdel(key: string): Promise<string | null>;
}

/** Criado por fábrica no módulo (o TTL é parâmetro, para o teste de expiração). */
export class OAuthStateStore {
  constructor(
    private readonly redis: RedisLike,
    private readonly ttlSeconds: number = OAUTH_STATE_TTL_SECONDS,
  ) {}

  async create(payload: OAuthStatePayload): Promise<string> {
    const state = randomBytes(32).toString("base64url");
    const stored = await this.redis.set(
      KEY_PREFIX + state,
      JSON.stringify(payload),
      "EX",
      this.ttlSeconds,
      "NX",
    );
    if (stored !== "OK") throw new Error("Não foi possível gravar o state do OAuth.");
    return state;
  }

  /** Devolve o payload uma única vez; `null` se desconhecido, expirado, já usado ou de outro fornecedor. */
  async consume(state: string, provider: IntegrationProvider): Promise<OAuthStatePayload | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(state)) return null;
    const raw = await this.redis.getdel(KEY_PREFIX + state);
    if (!raw) return null;
    try {
      const payload = JSON.parse(raw) as Partial<OAuthStatePayload>;
      if (
        payload.provider !== provider ||
        typeof payload.tenantId !== "string" ||
        typeof payload.userId !== "string"
      ) {
        return null;
      }
      return { tenantId: payload.tenantId, userId: payload.userId, provider };
    } catch {
      return null;
    }
  }
}
