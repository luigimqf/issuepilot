// Trava do webhook do Jira de uma integração, comum à API (sincronizar, desconectar) e ao worker (renovar):
// quem mexe nos ids do webhook passa por ela, para um não registrar, apagar ou renovar no meio do outro.
// Trava curta no Redis (sem segurar transação do banco durante as chamadas ao Jira).
import { randomUUID } from "node:crypto";

/** O mínimo do ioredis que a trava usa. */
export interface RedisLockClient {
  set(key: string, value: string, px: "PX", ms: number, nx: "NX"): Promise<"OK" | null>;
  eval(script: string, numKeys: number, ...args: string[]): Promise<unknown>;
}

export interface RedisLockOptions {
  ttlMs?: number;
  waitMs?: number;
  pollMs?: number;
}

const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

/** Serializa `fn` por chave; espera até `waitMs` pela trava e solta só a própria (token aleatório). */
export async function withRedisLock<T>(
  redis: RedisLockClient,
  key: string,
  fn: () => Promise<T>,
  options: RedisLockOptions = {},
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

export const jiraWebhookLockKey = (integrationId: string): string =>
  `lock:jira-webhook-sync:${integrationId}`;

/** `fn` sob a trava do webhook do Jira da integração. */
export function withJiraWebhookLock<T>(
  redis: RedisLockClient,
  integrationId: string,
  fn: () => Promise<T>,
  options?: RedisLockOptions,
): Promise<T> {
  return withRedisLock(redis, jiraWebhookLockKey(integrationId), fn, options);
}
