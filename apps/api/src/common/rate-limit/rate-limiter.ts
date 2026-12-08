import { createHash } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import { ApiError } from "../errors/api-error.js";

const WINDOW_SECONDS = 60;

/**
 * Limite de requisições por minuto (specs/requisitos-nao-funcionais.md › Segurança): janela fixa no Redis.
 * A chave leva só o hash do identificador (IP, usuário, token). Com o Redis fora, deixa passar e loga: o
 * limite protege contra abuso, não pode derrubar a API.
 */
export class RateLimiter {
  private readonly logger = new Logger("RateLimiter");

  constructor(
    private readonly redis: Redis,
    /** Separa os contadores de ambientes que dividem o mesmo Redis (testes). */
    private readonly keyPrefix = "",
  ) {}

  /** Conta uma requisição; acima de `limit` na janela → 429 RATE_LIMITED com `Retry-After`. */
  async hit(bucket: string, identifier: string, limit: number, message?: string): Promise<void> {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const window = Math.floor(nowSeconds / WINDOW_SECONDS);
    const digest = createHash("sha256").update(identifier).digest("hex").slice(0, 32);
    const key = `${this.keyPrefix}ratelimit:${bucket}:${digest}:${window}`;

    let count: number;
    try {
      const replies = await this.redis
        .multi()
        .incr(key)
        .expire(key, WINDOW_SECONDS * 2)
        .exec();
      const [error, value] = replies?.[0] ?? [new Error("sem resposta"), null];
      if (error) throw error;
      count = Number(value);
    } catch (err) {
      this.logger.warn(
        `Redis indisponível no limite "${bucket}": requisição liberada (${err instanceof Error ? err.name : "erro"}).`,
      );
      return;
    }

    if (count > limit) {
      const retryAfter = Math.max(1, (window + 1) * WINDOW_SECONDS - nowSeconds);
      throw ApiError.tooManyRequests(retryAfter, message);
    }
  }
}
