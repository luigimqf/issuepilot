// `state` do OAuth/instalação (proteção contra CSRF e contra ligar a conexão ao tenant errado): aleatório,
// de uso único, válido por 10 minutos e ligado ao tenant, ao usuário e ao fornecedor que iniciaram o fluxo.
// Fica no Redis: `SET NX EX` na criação e `GETDEL` no consumo (atômico: dois callbacks com o mesmo state
// não passam os dois).
// O `state` também fica ligado ao navegador de quem iniciou (spec 002 › Decisões, segunda revisão): o start
// devolve o `stateBinding` (SHA-256 do state), o console o grava num cookie httpOnly e o callback só aceita o
// state com esse cookie. Sem isso, a URL de autorização enviada a outra pessoa ligaria a conta dela ao tenant.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { integrationProviderSchema, type IntegrationProvider } from "@issue-pilot/contracts";

export const OAUTH_STATE_TTL_SECONDS = 600;
const KEY_PREFIX = "oauth-state:";

/**
 * Prefixo do state do vínculo da conta do usuário (feature 016). Serve **só** para escolher a tela de volta
 * quando o conteúdo já não existe (vencido, usado, forjado): quem autoriza é sempre o payload no Redis.
 */
const ACCOUNT_LINK_PREFIX = "link-";
const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const withoutPrefix = (state: string): string | null =>
  state.length === ACCOUNT_LINK_PREFIX.length + 43 && state.startsWith(ACCOUNT_LINK_PREFIX)
    ? state.slice(ACCOUNT_LINK_PREFIX.length)
    : null;

export function isAccountLinkState(state: string | undefined): boolean {
  const random = state === undefined ? null : withoutPrefix(state);
  return random !== null && STATE_PATTERN.test(random);
}

export interface OAuthStatePayload {
  tenantId: string;
  userId: string;
  provider: IntegrationProvider;
  /** Ausente = conexão do tenant (feature 002); `account_link` = vínculo da conta do usuário (feature 016). */
  purpose?: "account_link";
}

/**
 * Resultado do consumo. A recusa diz o motivo para o log (o callback nunca loga o state): `unknown` junta
 * desconhecido, expirado e já usado, que o Redis não distingue.
 */
export type ConsumeResult =
  | { ok: true; payload: OAuthStatePayload }
  | { ok: false; reason: "malformed" | "unknown" }
  | { ok: false; reason: "other_provider"; stateProvider: IntegrationProvider };

/** SHA-256 do state em base64url: o valor do cookie `ip_oauth_binding`. */
export const stateBindingOf = (state: string): string =>
  createHash("sha256").update(state).digest("base64url");

/** O cookie bate com o state? Comparação em tempo constante; cookie ausente ou de outro tamanho não bate. */
export function bindingMatches(state: string, binding: string | undefined): boolean {
  if (!binding) return false;
  const expected = Buffer.from(stateBindingOf(state));
  const received = Buffer.from(binding);
  return expected.length === received.length && timingSafeEqual(expected, received);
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

  async create(payload: OAuthStatePayload): Promise<{ state: string; stateBinding: string }> {
    const random = randomBytes(32).toString("base64url");
    const state = payload.purpose === "account_link" ? `${ACCOUNT_LINK_PREFIX}${random}` : random;
    const stored = await this.redis.set(
      KEY_PREFIX + state,
      JSON.stringify(payload),
      "EX",
      this.ttlSeconds,
      "NX",
    );
    if (stored !== "OK") throw new Error("Não foi possível gravar o state do OAuth.");
    return { state, stateBinding: stateBindingOf(state) };
  }

  /**
   * Devolve o payload uma única vez. Recusa malformado, desconhecido (inclui expirado e já usado) e de outro
   * fornecedor; o de outro fornecedor também é consumido (não serve mais para nenhum).
   */
  async consume(state: string, provider: IntegrationProvider): Promise<ConsumeResult> {
    if (!STATE_PATTERN.test(state) && !isAccountLinkState(state))
      return { ok: false, reason: "malformed" };
    const raw = await this.redis.getdel(KEY_PREFIX + state);
    if (!raw) return { ok: false, reason: "unknown" };
    let payload: Partial<OAuthStatePayload>;
    try {
      payload = JSON.parse(raw) as Partial<OAuthStatePayload>;
    } catch {
      return { ok: false, reason: "unknown" };
    }
    const stateProvider = integrationProviderSchema.safeParse(payload.provider);
    if (
      !stateProvider.success ||
      typeof payload.tenantId !== "string" ||
      typeof payload.userId !== "string" ||
      (payload.purpose !== undefined && payload.purpose !== "account_link")
    ) {
      return { ok: false, reason: "unknown" };
    }
    if (stateProvider.data !== provider) {
      return { ok: false, reason: "other_provider", stateProvider: stateProvider.data };
    }
    return {
      ok: true,
      payload: {
        tenantId: payload.tenantId,
        userId: payload.userId,
        provider,
        ...(payload.purpose ? { purpose: payload.purpose } : {}),
      },
    };
  }
}
