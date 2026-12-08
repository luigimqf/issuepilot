// Limitador de requisições (feature 007): janela fixa de um minuto no Redis.
import { randomUUID } from "node:crypto";
import { Controller, Get, Logger } from "@nestjs/common";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/common/errors/api-error.js";
import { Public } from "../src/common/guards/decorators.js";
import { RateLimiter } from "../src/common/rate-limit/rate-limiter.js";
import { createTestApp, type TestApp } from "./helpers.js";

const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
  lazyConnect: true,
  maxRetriesPerRequest: 2,
});
const prefix = `test-${randomUUID()}:`;

afterAll(() => redis.disconnect());
afterEach(() => vi.restoreAllMocks());

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error("era esperado um ApiError");
}

describe("RateLimiter", () => {
  const limiter = new RateLimiter(redis, prefix);

  it("deixa passar até o limite e recusa a seguinte com 429 e Retry-After", async () => {
    const key = randomUUID();
    for (let i = 0; i < 3; i += 1) await limiter.hit("teste", key, 3);
    const error = await rejection(limiter.hit("teste", key, 3));
    expect(error.status).toBe(429);
    expect(error.toBody()).toEqual({
      code: "RATE_LIMITED",
      message: "Muitas requisições. Tente de novo em instantes.",
    });
    const retryAfter = Number(error.headers?.["Retry-After"]);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  it("mensagem própria quando informada", async () => {
    const key = randomUUID();
    await limiter.hit("teste", key, 1);
    const error = await rejection(limiter.hit("teste", key, 1, "Muitas buscas em pouco tempo."));
    expect(error.message).toBe("Muitas buscas em pouco tempo.");
  });

  it("chaves e baldes diferentes não se somam", async () => {
    const key = randomUUID();
    await limiter.hit("a", key, 1);
    await limiter.hit("b", key, 1);
    await limiter.hit("a", randomUUID(), 1);
    await expect(limiter.hit("a", key, 1)).rejects.toBeInstanceOf(ApiError);
  });

  it("a chave no Redis não leva o identificador (IP, usuário, token)", async () => {
    const key = `203.0.113.7-${randomUUID()}`;
    await limiter.hit("ip", key, 5);
    const keys = await redis.keys(`${prefix}*`);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.join("\n")).not.toContain(key);
    expect(keys.join("\n")).not.toContain("203.0.113.7");
    const ttl = await redis.ttl(keys.find((k) => k.includes(":ip:"))!);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(120);
  });

  it("com o Redis fora, deixa passar e loga sem a chave", async () => {
    const logged: string[] = [];
    vi.spyOn(Logger.prototype, "warn").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    const down = new Redis("redis://127.0.0.1:1", {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    down.on("error", () => undefined);
    const offline = new RateLimiter(down, prefix);
    const key = `ana@acme.com-${randomUUID()}`;
    for (let i = 0; i < 3; i += 1) await offline.hit("teste", key, 1);
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join("\n")).not.toContain(key);
    down.disconnect();
  });
});

@Controller("probe-rate")
class ProbeController {
  constructor(private readonly limiter: RateLimiter) {}

  @Get()
  @Public()
  async probe(): Promise<{ ok: true }> {
    await this.limiter.hit("probe", "fixo", 2);
    return { ok: true };
  }
}

describe("429 na resposta HTTP", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ controllers: [ProbeController] });
  });
  afterAll(() => t.close());

  it("corpo no formato do contrato e header Retry-After", async () => {
    expect((await fetch(`${t.baseUrl}/probe-rate`)).status).toBe(200);
    expect((await fetch(`${t.baseUrl}/probe-rate`)).status).toBe(200);
    const limited = await fetch(`${t.baseUrl}/probe-rate`);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({
      code: "RATE_LIMITED",
      message: "Muitas requisições. Tente de novo em instantes.",
    });
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });
});
