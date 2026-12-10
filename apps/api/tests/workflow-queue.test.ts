// Feature 009: a API enfileira na fila `workflow` (BullMQ) a sincronização com o issue tracker, os
// comentários e os eventos de webhook.
import { Logger } from "@nestjs/common";
import {
  ASSIGNED_INTAKE_JOB,
  assignedIntakeDeduplicationId,
  ISSUE_COMMENT_JOB,
  ISSUE_INTAKE_JOB,
  ISSUE_SYNC_JOB,
  WEBHOOK_EVENTS_JOB,
  WORKFLOW_QUEUE,
} from "@issue-pilot/domain";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { uuidv7 } from "uuidv7";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { BullWorkflowQueue, type JobQueue, type JobRunner } from "../src/infra/queues.js";

interface Added {
  name: string;
  data: unknown;
  opts: Record<string, unknown>;
}

function recording(): { added: Added[]; queue: JobQueue<unknown> } {
  const added: Added[] = [];
  return {
    added,
    queue: {
      add: async (name, data, opts) => {
        added.push({ name, data, opts: opts as Record<string, unknown> });
      },
    },
  };
}

const failing: JobQueue<unknown> = {
  add: async () => {
    throw new Error("connect ECONNREFUSED redis://usuario:senha-secreta@redis:6379");
  },
};

describe("BullWorkflowQueue (fila simulada)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sincronização: um job por tarefa, 8 tentativas com a espera própria", async () => {
    const { added, queue } = recording();
    const job = { tenantId: uuidv7(), issueId: uuidv7() };
    await new BullWorkflowQueue(() => queue).enqueueSync(job);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      name: ISSUE_SYNC_JOB,
      data: job,
      opts: {
        jobId: `issue-sync-${job.issueId}`,
        attempts: 8,
        backoff: { type: "custom" },
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
  });

  it("comentário e eventos de webhook: um job por comentário e por entrega", async () => {
    const { added, queue } = recording();
    const workflow = new BullWorkflowQueue(() => queue);
    const comment = { tenantId: uuidv7(), issueId: uuidv7(), commentId: uuidv7(), body: "Olá" };
    const delivery = {
      tenantId: uuidv7(),
      deliveryRowId: uuidv7(),
      provider: "jira" as const,
      events: [],
    };
    await workflow.enqueueComment(comment);
    await workflow.enqueueWebhookEvents(delivery);
    expect(added.map((a) => [a.name, a.opts.jobId])).toEqual([
      [ISSUE_COMMENT_JOB, `issue-comment-${comment.commentId}`],
      [WEBHOOK_EVENTS_JOB, `webhook-${delivery.deliveryRowId}`],
    ]);
    expect(added[0]!.opts).toMatchObject({ attempts: 8, backoff: { type: "custom" } });
    expect(added[1]!.opts).toMatchObject({ attempts: 3 });
  });

  it("falha ao enfileirar a sincronização é engolida e logada sem a mensagem do erro", async () => {
    const logged: string[] = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    const job = { tenantId: uuidv7(), issueId: uuidv7() };
    await expect(new BullWorkflowQueue(() => failing).enqueueSync(job)).resolves.toBeUndefined();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(job.issueId);
    expect(logged[0]).not.toContain("senha-secreta");
  });

  it("falha ao enfileirar comentário ou webhook rejeita (vira 503), sem logar o texto", async () => {
    const logged: string[] = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    const workflow = new BullWorkflowQueue(() => failing);
    await expect(
      workflow.enqueueComment({
        tenantId: uuidv7(),
        issueId: uuidv7(),
        commentId: uuidv7(),
        body: "texto do comentário",
      }),
    ).rejects.toThrow();
    await expect(
      workflow.enqueueWebhookEvents({
        tenantId: uuidv7(),
        deliveryRowId: uuidv7(),
        provider: "jira",
        events: [],
      }),
    ).rejects.toThrow();
    expect(logged.join("\n")).not.toContain("texto do comentário");
    expect(logged.join("\n")).not.toContain("senha-secreta");
  });

  it("o enfileiramento não espera o Redis além do limite", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const hanging: JobQueue<unknown> = { add: () => new Promise(() => {}) };
    const workflow = new BullWorkflowQueue(() => hanging, 20);
    await expect(
      workflow.enqueueSync({ tenantId: uuidv7(), issueId: uuidv7() }),
    ).resolves.toBeUndefined();
    await expect(
      workflow.enqueueComment({ tenantId: uuidv7(), issueId: uuidv7(), commentId: "c", body: "x" }),
    ).rejects.toThrow();
  });
});

/** Fila simulada com o `add` atrasado (chega ao Redis depois do limite) e o estado de cada job. */
function lateQueue(states: Record<string, string> = {}) {
  const calls: string[] = [];
  let release: () => void = () => {};
  const landed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queue: JobQueue<unknown> = {
    add: async (_name, _data, opts) => {
      await landed;
      calls.push(`add ${String(opts.jobId)}`);
    },
    getJobState: async (jobId) => states[jobId] ?? "unknown",
    remove: async (jobId) => {
      calls.push(`remove ${jobId}`);
      return 1;
    },
  };
  return { calls, queue, release };
}

describe("BullWorkflowQueue: revisão independente (feature 009)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("comentário espera 5 s antes da primeira tentativa", async () => {
    const { added, queue } = recording();
    await new BullWorkflowQueue(() => queue).enqueueComment({
      tenantId: uuidv7(),
      issueId: uuidv7(),
      commentId: uuidv7(),
      body: "Olá",
    });
    expect(added[0]!.opts).toMatchObject({ delay: 5_000 });
  });

  it("comentário que chega à fila depois do 503 é retirado antes de rodar", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const late = lateQueue();
    const workflow = new BullWorkflowQueue(() => late.queue, 20);
    const comment = { tenantId: uuidv7(), issueId: uuidv7(), commentId: uuidv7(), body: "x" };
    await expect(workflow.enqueueComment(comment)).rejects.toThrow();
    late.release();
    await vi.waitFor(() =>
      expect(late.calls).toEqual([
        `add issue-comment-${comment.commentId}`,
        `remove issue-comment-${comment.commentId}`,
      ]),
    );
  });

  it("comentário atrasado que não pôde ser retirado (já rodando) fica no log, sem o texto", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const warned: string[] = [];
    vi.spyOn(Logger.prototype, "warn").mockImplementation((message: unknown) => {
      warned.push(String(message));
    });
    const late = lateQueue();
    late.queue.remove = async () => 0;
    const workflow = new BullWorkflowQueue(() => late.queue, 20);
    const comment = {
      tenantId: uuidv7(),
      issueId: uuidv7(),
      commentId: uuidv7(),
      body: "texto secreto",
    };
    await expect(workflow.enqueueComment(comment)).rejects.toThrow();
    late.release();
    await vi.waitFor(() => expect(warned).toHaveLength(1));
    expect(warned[0]).toContain(comment.commentId);
    expect(warned[0]).not.toContain("texto secreto");
  });

  it("entrega de webhook que chega à fila depois do 503 roda normalmente (não é retirada)", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const late = lateQueue();
    const workflow = new BullWorkflowQueue(() => late.queue, 20);
    const delivery = {
      tenantId: uuidv7(),
      deliveryRowId: uuidv7(),
      provider: "jira" as const,
      events: [],
    };
    await expect(workflow.enqueueWebhookEvents(delivery)).rejects.toThrow();
    late.release();
    await vi.waitFor(() => expect(late.calls).toEqual([`add webhook-${delivery.deliveryRowId}`]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(late.calls).toEqual([`add webhook-${delivery.deliveryRowId}`]);
  });

  it("sincronização que espera nova tentativa é recomeçada: sai da espera e volta com as 8 tentativas", async () => {
    const job = { tenantId: uuidv7(), issueId: uuidv7() };
    const late = lateQueue({ [`issue-sync-${job.issueId}`]: "delayed" });
    late.release();
    await new BullWorkflowQueue(() => late.queue).enqueueSync(job);
    expect(late.calls).toEqual([
      `remove issue-sync-${job.issueId}`,
      `add issue-sync-${job.issueId}`,
    ]);
  });

  it.each(["active", "waiting", "unknown"])(
    "sincronização com job %s: não mexe no job (o id barra a repetição)",
    async (state) => {
      const job = { tenantId: uuidv7(), issueId: uuidv7() };
      const late = lateQueue({ [`issue-sync-${job.issueId}`]: state });
      late.release();
      await new BullWorkflowQueue(() => late.queue).enqueueSync(job);
      expect(late.calls).toEqual([`add issue-sync-${job.issueId}`]);
    },
  );
});

describe("BullWorkflowQueue: segunda revisão independente (feature 009)", () => {
  afterEach(() => vi.restoreAllMocks());

  const comment = () => ({
    tenantId: uuidv7(),
    issueId: uuidv7(),
    commentId: uuidv7(),
    body: "texto secreto",
  });

  it("cancelComment retira o job do comentário (que ainda espera os 5 s)", async () => {
    const late = lateQueue();
    late.release();
    const job = comment();
    expect(await new BullWorkflowQueue(() => late.queue).cancelComment(job)).toBe(true);
    expect(late.calls).toEqual([`remove issue-comment-${job.commentId}`]);
  });

  it.each([
    ["o job já está rodando", async () => 0],
    [
      "o Redis está fora",
      async () => {
        throw new Error("connect ECONNREFUSED redis://usuario:senha-secreta@redis:6379");
      },
    ],
  ])(
    "cancelComment sem retirar (%s): devolve false e fica no log, sem o texto",
    async (_name, remove) => {
      const warned: string[] = [];
      vi.spyOn(Logger.prototype, "warn").mockImplementation((message: unknown) => {
        warned.push(String(message));
      });
      const late = lateQueue();
      late.queue.remove = remove;
      const job = comment();
      expect(await new BullWorkflowQueue(() => late.queue).cancelComment(job)).toBe(false);
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain(job.commentId);
      expect(warned[0]).not.toContain("texto secreto");
      expect(warned[0]).not.toContain("senha-secreta");
    },
  );
});

// ── Feature 010 (ADR-0013): a API enfileira a entrada na pipeline e espera o resultado do worker ──

describe("BullWorkflowQueue: entrada na pipeline com espera", () => {
  afterEach(() => vi.restoreAllMocks());

  interface Run {
    name: string;
    data: unknown;
    opts: Record<string, unknown>;
    waitMs: number;
  }
  const noQueue = () => {
    throw new Error("a fila de enfileiramento não deveria ser usada");
  };
  const runnerOf = (answer: (run: Run) => Promise<unknown>) => {
    const runs: Run[] = [];
    const runner: JobRunner = {
      run: (name, data, opts, waitMs) => {
        const run = { name, data, opts: opts as Record<string, unknown>, waitMs };
        runs.push(run);
        return answer(run);
      },
    };
    return {
      runs,
      queue: new BullWorkflowQueue(noQueue, { intakeWaitMs: 150, runner: () => runner }),
    };
  };

  it("as tarefas do dev: job sem id fixo, uma tentativa, e o resultado do worker volta", async () => {
    const { runs, queue } = runnerOf(async () => ({ status: "ok" }));
    const job = { tenantId: uuidv7(), userId: uuidv7() };
    expect(await queue.runAssignedIntake(job)).toEqual({ status: "ok" });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ name: ASSIGNED_INTAKE_JOB, data: job, waitMs: 150 });
    expect(runs[0]!.opts).toMatchObject({ attempts: 1 });
    expect(runs[0]!.opts).not.toHaveProperty("jobId");
    // Um job por dev enquanto ele espera ou roda (deduplicação do BullMQ, não id fixo).
    expect(runs[0]!.opts).toMatchObject({
      deduplication: { id: assignedIntakeDeduplicationId(job) },
    });
    expect(assignedIntakeDeduplicationId(job)).not.toBe(
      assignedIntakeDeduplicationId({ ...job, userId: uuidv7() }),
    );
    expect(assignedIntakeDeduplicationId(job)).not.toBe(
      assignedIntakeDeduplicationId({ ...job, tenantId: uuidv7() }),
    );
  });

  it.each(["account_not_linked", "tracker_unavailable"])("repassa %s", async (status) => {
    const { queue } = runnerOf(async () => ({ status }));
    expect(await queue.runAssignedIntake({ tenantId: uuidv7(), userId: uuidv7() })).toEqual({
      status,
    });
  });

  it("uma tarefa: repassa ok, not_found e tracker_unavailable", async () => {
    for (const status of ["ok", "not_found", "tracker_unavailable"]) {
      const { runs, queue } = runnerOf(async () => ({ status }));
      const job = { tenantId: uuidv7(), issueKey: "PAG-42" };
      expect(await queue.runIssueIntake(job)).toEqual({ status });
      expect(runs[0]).toMatchObject({ name: ISSUE_INTAKE_JOB, data: job });
    }
  });

  it("prazo estourado: timeout, sem rejeitar nem esperar o worker", async () => {
    const { queue } = runnerOf(() => new Promise(() => undefined));
    const started = Date.now();
    expect(await queue.runAssignedIntake({ tenantId: uuidv7(), userId: uuidv7() })).toEqual({
      status: "timeout",
    });
    expect(await queue.runIssueIntake({ tenantId: uuidv7(), issueKey: "PAG-1" })).toEqual({
      status: "timeout",
    });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("fila fora, job que falhou ou resposta fora do formato: timeout, e o log não leva a URL do Redis", async () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const broken = runnerOf(async () => {
      throw new Error("connect ECONNREFUSED redis://usuario:senha-secreta@redis:6379");
    });
    expect(await broken.queue.runAssignedIntake({ tenantId: uuidv7(), userId: uuidv7() })).toEqual({
      status: "timeout",
    });
    for (const answer of [null, "ok", {}, { status: "qualquer" }, { status: "not_found" }]) {
      const odd = runnerOf(async () => answer);
      expect(
        await odd.queue.runAssignedIntake({ tenantId: uuidv7(), userId: uuidv7() }),
        JSON.stringify(answer),
      ).toEqual({ status: "timeout" });
    }
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain("senha-secreta");
  });

  it("o prazo vem de ISSUE_INTAKE_WAIT_MS (padrão 8 s); valor inválido impede a subida", () => {
    const base = { DATABASE_URL: "postgres://localhost/x" };
    expect(loadConfig(base).issueIntakeWaitMs).toBe(8_000);
    expect(loadConfig({ ...base, ISSUE_INTAKE_WAIT_MS: "1500" }).issueIntakeWaitMs).toBe(1_500);
    for (const value of ["0", "-1", "abc", "1.5"]) {
      expect(() => loadConfig({ ...base, ISSUE_INTAKE_WAIT_MS: value }), value).toThrow(
        "ISSUE_INTAKE_WAIT_MS",
      );
    }
  });
});

// O caminho real (BullMQ + Redis local): a conexão da API tem `maxRetriesPerRequest`, que o `QueueEvents` do
// BullMQ não aceita; a espera precisa funcionar mesmo assim.
describe("BullWorkflowQueue.forRedis: espera de verdade pelo worker (Redis local)", () => {
  const prefix = `test-intake-${uuidv7()}`;
  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  let apiRedis: Redis;
  let workerRedis: Redis;
  let worker: Worker;
  let queue: BullWorkflowQueue;

  beforeAll(async () => {
    // Mesmas opções da conexão da API (infra.module.ts).
    apiRedis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
    workerRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    worker = new Worker(
      WORKFLOW_QUEUE,
      async (job) => {
        if (job.name === ASSIGNED_INTAKE_JOB) return { status: "account_not_linked" };
        if ((job.data as { issueKey: string }).issueKey === "PAG-500") throw new Error("falhou");
        return { status: "ok" };
      },
      { connection: workerRedis, prefix },
    );
    await worker.waitUntilReady();
    queue = BullWorkflowQueue.forRedis(apiRedis, prefix, 5_000);
  });

  afterAll(async () => {
    await queue.close();
    await worker.close();
    const keys = await workerRedis.keys(`${prefix}:*`);
    if (keys.length > 0) await workerRedis.del(...keys);
    apiRedis.disconnect();
    workerRedis.disconnect();
  });

  it("devolve o que o worker respondeu, nos dois jobs e em pedidos seguidos", async () => {
    const tenantId = uuidv7();
    expect(await queue.runIssueIntake({ tenantId, issueKey: "PAG-1" })).toEqual({ status: "ok" });
    expect(await queue.runAssignedIntake({ tenantId, userId: uuidv7() })).toEqual({
      status: "account_not_linked",
    });
    expect(await queue.runIssueIntake({ tenantId, issueKey: "PAG-1" })).toEqual({ status: "ok" });
  }, 20_000);

  it("job que falha no worker vira timeout, sem esperar o prazo inteiro", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const started = Date.now();
    expect(await queue.runIssueIntake({ tenantId: uuidv7(), issueKey: "PAG-500" })).toEqual({
      status: "timeout",
    });
    expect(Date.now() - started).toBeLessThan(4_000);
  }, 20_000);
});

// Com o worker parado, cada `list` deixava um job a mais na fila; quando ele voltava, todos liam o Jira.
describe("BullWorkflowQueue.forRedis: um job das tarefas do dev por vez (Redis local)", () => {
  const prefix = `test-intake-dedup-${uuidv7()}`;
  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  let apiRedis: Redis;
  let workerRedis: Redis;
  let inspect: Queue;
  let queue: BullWorkflowQueue;

  beforeAll(async () => {
    apiRedis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
    workerRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    inspect = new Queue(WORKFLOW_QUEUE, { connection: workerRedis, prefix });
    queue = BullWorkflowQueue.forRedis(apiRedis, prefix, 1_000);
  });

  afterAll(async () => {
    await queue.close();
    await inspect.close();
    const keys = await workerRedis.keys(`${prefix}:*`);
    if (keys.length > 0) await workerRedis.del(...keys);
    apiRedis.disconnect();
    workerRedis.disconnect();
  });

  it("worker parado: pedidos seguidos do mesmo dev deixam um job só; terminado, o próximo cria outro", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const tenantId = uuidv7();
    const [ana, bia] = [uuidv7(), uuidv7()];
    for (let i = 0; i < 3; i += 1) {
      expect(await queue.runAssignedIntake({ tenantId, userId: ana })).toEqual({
        status: "timeout",
      });
    }
    expect(await queue.runAssignedIntake({ tenantId, userId: bia })).toEqual({ status: "timeout" });
    expect(await inspect.getWaitingCount()).toBe(2);

    const processed: string[] = [];
    const worker = new Worker(
      WORKFLOW_QUEUE,
      async (job) => {
        processed.push((job.data as { userId: string }).userId);
        return { status: "ok" };
      },
      { connection: workerRedis.duplicate(), prefix },
    );
    try {
      await expect.poll(() => processed.length, { timeout: 5_000 }).toBe(2);
      expect(processed.sort()).toEqual([ana, bia].sort());
      // O job terminou e a chave da deduplicação saiu: o pedido seguinte roda de novo.
      expect(await queue.runAssignedIntake({ tenantId, userId: ana })).toEqual({ status: "ok" });
      expect(processed.filter((id) => id === ana)).toHaveLength(2);
    } finally {
      await worker.close();
    }
  }, 20_000);
});
