// Trava curta no Redis para serializar uma operação por chave (ex.: sincronizar o webhook de uma integração),
// sem segurar transação do banco durante chamadas ao fornecedor.
import { randomUUID } from "node:crypto";

export interface RedisLockClient {
  set(key: string, value: string, px: "PX", ms: number, nx: "NX"): Promise<"OK" | null>;
  eval(script: string, numKeys: number, ...args: string[]): Promise<unknown>;
}

const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export async function withRedisLock<T>(
  redis: RedisLockClient,
  key: string,
  fn: () => Promise<T>,
  options: { ttlMs?: number; waitMs?: number; pollMs?: number } = {},
): Promise<T> {
  const { ttlMs = 60_000, waitMs = 15_000, pollMs = 100 } = options;
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  while ((await redis.set(key, token, "PX", ttlMs, "NX")) !== "OK") {
    if (Date.now() > deadline) throw new Error(`Trava ocupada: ${key}`);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  try {
    return await fn();
  } finally {
    await redis.eval(RELEASE, 1, key, token);
  }
}
