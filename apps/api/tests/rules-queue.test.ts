// T15: a API enfileira a checagem de consistência regra × regra para o worker (BullMQ).
import { Logger } from "@nestjs/common";
import { RULE_CONSISTENCY_CHECK_JOB, RULES_QUEUE } from "@issue-pilot/domain";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { uuidv7 } from "uuidv7";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { BullRuleConsistencyQueue, type JobQueue } from "../src/infra/queues.js";

const job = () => ({ tenantId: uuidv7(), ruleId: uuidv7(), version: 2 });

describe("BullRuleConsistencyQueue (fila simulada)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("o job leva tenantId, ruleId e versão, com o id pela regra e versão e 3 tentativas", async () => {
    const added: Array<{ name: string; data: unknown; opts: Record<string, unknown> }> = [];
    const queue: JobQueue = {
      add: async (name, data, opts) => {
        added.push({ name, data, opts: opts as Record<string, unknown> });
      },
    };
    const data = job();
    await new BullRuleConsistencyQueue(() => queue).enqueue(data);
    expect(added).toHaveLength(1);
    expect(added[0]!.name).toBe(RULE_CONSISTENCY_CHECK_JOB);
    expect(added[0]!.data).toEqual(data);
    expect(added[0]!.opts).toMatchObject({
      jobId: `rule-consistency_${data.ruleId}_v2`,
      attempts: 3,
      backoff: { type: "exponential", delay: 60_000 },
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  it("erro ao enfileirar é engolido e logado sem a mensagem do erro", async () => {
    const logged: string[] = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    const queue: JobQueue = {
      add: async () => {
        throw new Error("connect ECONNREFUSED redis://usuario:senha-secreta@redis:6379");
      },
    };
    const data = job();
    await expect(new BullRuleConsistencyQueue(() => queue).enqueue(data)).resolves.toBeUndefined();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(data.ruleId);
    expect(logged[0]).not.toContain("senha-secreta");
    expect(logged[0]).not.toContain("ECONNREFUSED");
  });

  it("Redis que não responde: a requisição não fica presa, o erro é logado e a fila é recriada depois", async () => {
    const logged: string[] = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    const close = vi.fn(async () => {});
    const hanging: JobQueue = { add: () => new Promise(() => {}), close };
    const healthy: JobQueue = { add: vi.fn(async () => {}) };
    const factory = vi.fn<() => JobQueue>().mockReturnValueOnce(hanging).mockReturnValue(healthy);
    const queue = new BullRuleConsistencyQueue(factory, 50);

    const started = Date.now();
    await expect(queue.enqueue(job())).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("EnqueueTimeoutError");
    expect(close).toHaveBeenCalledTimes(1);

    await queue.enqueue(job());
    expect(factory).toHaveBeenCalledTimes(2);
    expect(healthy.add).toHaveBeenCalledTimes(1);
  });

  it("depois de uma falha ao enfileirar, a próxima tentativa usa uma fila nova", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const broken: JobQueue = {
      add: async () => {
        throw new Error("Connection is closed.");
      },
    };
    const added: unknown[] = [];
    const healthy: JobQueue = { add: async (_name, data) => void added.push(data) };
    const factory = vi.fn<() => JobQueue>().mockReturnValueOnce(broken).mockReturnValue(healthy);
    const queue = new BullRuleConsistencyQueue(factory);
    await queue.enqueue(job());
    const data = job();
    await queue.enqueue(data);
    expect(factory).toHaveBeenCalledTimes(2);
    expect(added).toEqual([data]);
  });

  it("a fila só é criada no primeiro enfileiramento", async () => {
    const factory = vi.fn((): JobQueue => ({ add: async () => {} }));
    const queue = new BullRuleConsistencyQueue(factory);
    expect(factory).not.toHaveBeenCalled();
    await queue.enqueue(job());
    await queue.enqueue(job());
    expect(factory).toHaveBeenCalledTimes(1);
  });
});

describe("BullRuleConsistencyQueue (Redis real)", () => {
  // Prefixo próprio do teste: nenhum worker (nem o do compose) consome estes jobs.
  const prefix = `test-${uuidv7().slice(-8)}`;
  let redis: Redis;
  let reader: Queue;

  beforeAll(() => {
    redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
      maxRetriesPerRequest: null,
    });
    reader = new Queue(RULES_QUEUE, { connection: redis, prefix });
  });
  afterAll(async () => {
    await reader.obliterate({ force: true });
    await reader.close();
    await redis.quit();
  });

  it("grava o job na fila `rules` com o prefixo configurado; o mesmo id não entra duas vezes", async () => {
    const queue = BullRuleConsistencyQueue.forRedis(redis, prefix);
    const data = job();
    await queue.enqueue(data);
    await queue.enqueue(data);
    const waiting = await reader.getJobs(["waiting", "delayed", "prioritized"]);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.name).toBe(RULE_CONSISTENCY_CHECK_JOB);
    expect(waiting[0]!.data).toEqual(data);
    await queue.close();
  });
});

describe("QUEUE_PREFIX", () => {
  it("padrão `bull`; o ambiente troca", () => {
    const base = { DATABASE_URL: "postgres://x" };
    expect(loadConfig(base).queuePrefix).toBe("bull");
    expect(loadConfig({ ...base, QUEUE_PREFIX: "e2e" }).queuePrefix).toBe("e2e");
  });
});
