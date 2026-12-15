// Feature 009: a API enfileira na fila `workflow` (BullMQ) a sincronização com o issue tracker, os
// comentários e os eventos de webhook.
import { Logger } from "@nestjs/common";
import {
  ASSIGNED_INTAKE_JOB,
  assignedIntakeDeduplicationId,
  CONFLICTS_QUEUE,
  ISSUE_COMMENT_JOB,
  ISSUE_CONTEXT_JOB,
  ISSUE_INTAKE_JOB,
  ISSUE_SYNC_JOB,
  RULE_CONFLICT_JOB,
  WEBHOOK_EVENTS_JOB,
  WORKFLOW_QUEUE,
} from "@issue-pilot/domain";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { uuidv7 } from "uuidv7";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import {
  BullWorkflowQueue,
  CONFLICTS_EVENTS_MAX_LEN,
  type JobQueue,
  type JobRunner,
} from "../src/infra/queues.js";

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

// Feature 011 (ADR-0014): o contexto da spec e a validação de conflito também são pedidos ao worker, com
// espera. O julgamento roda numa fila própria (`conflicts`).
describe("BullWorkflowQueue: contexto da spec e validação de conflito com espera", () => {
  afterEach(() => vi.restoreAllMocks());

  interface Run {
    name: string;
    data: unknown;
    opts: Record<string, unknown>;
    waitMs: number;
    queue: string | undefined;
  }
  const noQueue = () => {
    throw new Error("a fila de enfileiramento não deveria ser usada");
  };
  const runnerOf = (answer: (run: Run) => Promise<unknown>) => {
    const runs: Run[] = [];
    const runner: JobRunner = {
      run: (name, data, opts, waitMs, queue) => {
        const run = { name, data, opts: opts as Record<string, unknown>, waitMs, queue };
        runs.push(run);
        return answer(run);
      },
    };
    return {
      runs,
      queue: new BullWorkflowQueue(noQueue, {
        contextWaitMs: 120,
        conflictWaitMs: 180,
        runner: () => runner,
      }),
    };
  };
  const contextJob = () => ({ tenantId: uuidv7(), issueId: uuidv7() });
  const conflictJob = () => ({
    tenantId: uuidv7(),
    issueId: uuidv7(),
    repositoryId: uuidv7(),
    subject: "spec" as const,
    text: "# Spec",
  });
  const conflict = {
    ruleVersionId: uuidv7(),
    ruleTitle: "Nunca registrar dados pessoais em logs",
    ruleVersion: 3,
    severity: "blocker",
    explanation: "Loga o CPF.",
  };

  it("contexto: job na fila workflow, uma tentativa, com o prazo da espera; o conteúdo volta inteiro", async () => {
    const answer = {
      status: "ok",
      description: "## Contexto\n\nPix.",
      comments: [{ author: "Bia", body: "Mudou.", createdAt: "2026-12-10T12:00:00.000Z" }],
    };
    const { runs, queue } = runnerOf(async () => answer);
    const job = contextJob();
    const before = Date.now();
    expect(await queue.runIssueContext(job)).toEqual(answer);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ name: ISSUE_CONTEXT_JOB, data: job, waitMs: 120 });
    // O prazo vai no job: o worker não lê o Jira depois dele e apaga o job que terminar tarde.
    const { expiresAt } = runs[0]!.data as { expiresAt: number };
    expect(expiresAt).toBeGreaterThanOrEqual(before + 120);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 120);
    expect(runs[0]!.queue ?? WORKFLOW_QUEUE).toBe(WORKFLOW_QUEUE);
    expect(runs[0]!.opts).toEqual({
      attempts: 1,
      removeOnComplete: { age: 60 },
      removeOnFail: { age: 60 },
    });
  });

  it.each(["not_found", "tracker_unavailable"])("contexto: repassa %s", async (status) => {
    const { queue } = runnerOf(async () => ({ status }));
    expect(await queue.runIssueContext(contextJob())).toEqual({ status });
  });

  it("conflito: job na fila conflicts, com o prazo próprio, e os conflitos voltam", async () => {
    const answer = { status: "ok", conflicts: [conflict] };
    const { runs, queue } = runnerOf(async () => answer);
    const job = conflictJob();
    expect(await queue.runRuleConflictCheck(job)).toEqual(answer);
    const before = Date.now();
    expect(runs[0]).toMatchObject({
      name: RULE_CONFLICT_JOB,
      data: job,
      waitMs: 180,
      queue: CONFLICTS_QUEUE,
    });
    // O prazo vai no job: passado o fim da espera, o worker o descarta sem chamar a IA.
    const { expiresAt } = runs[0]!.data as { expiresAt: number };
    expect(expiresAt).toBeGreaterThan(before - 1_000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 180);
    expect(runs[0]!.opts).toMatchObject({ attempts: 1, removeOnComplete: { age: 60 } });
    expect(runs[0]!.opts).not.toHaveProperty("jobId");
    const none = runnerOf(async () => ({ status: "ok", conflicts: [] }));
    expect(await none.queue.runRuleConflictCheck(job)).toEqual({ status: "ok", conflicts: [] });
  });

  it("conflito de feedback: os conflitos com documento e a mudança de escopo também voltam (feature 012)", async () => {
    const document = {
      documentId: "0190a000-0000-7000-8000-000000000001",
      documentVersionId: "0190a000-0000-7000-8000-000000000002",
      title: "politica-lgpd.pdf",
      version: 2,
      explanation: "O documento proíbe enviar CPF a terceiros.",
    };
    const scopeChange = {
      detected: true,
      affectedAcceptanceCriteria: ["AC-2"],
      explanation: "Remove o AC-2.",
    };
    const answer = {
      status: "ok",
      conflicts: [conflict],
      documentConflicts: [document],
      scopeChange,
    };
    const { queue } = runnerOf(async () => answer);
    expect(await queue.runRuleConflictCheck({ ...conflictJob(), subject: "feedback" })).toEqual(
      answer,
    );
    // Campos fora do formato viram timeout, como os das regras.
    for (const odd of [
      { ...answer, documentConflicts: "x" },
      { ...answer, documentConflicts: [{ ...document, version: "2" }] },
      { ...answer, documentConflicts: [{ ...document, documentVersionId: 7 }] },
      {
        ...answer,
        scopeChange: { detected: "sim", affectedAcceptanceCriteria: [], explanation: null },
      },
      { ...answer, scopeChange: { ...scopeChange, affectedAcceptanceCriteria: [2] } },
      { ...answer, scopeChange: { ...scopeChange, explanation: 7 } },
    ]) {
      const broken = runnerOf(async () => odd);
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      expect(await broken.queue.runRuleConflictCheck(conflictJob()), JSON.stringify(odd)).toEqual({
        status: "timeout",
      });
    }
  });

  it("conflito: `unavailable` do worker é repassado", async () => {
    const { queue } = runnerOf(async () => ({ status: "unavailable" }));
    expect(await queue.runRuleConflictCheck(conflictJob())).toEqual({ status: "unavailable" });
  });

  it("prazo estourado: timeout, sem rejeitar nem esperar o worker", async () => {
    const { queue } = runnerOf(() => new Promise(() => undefined));
    const started = Date.now();
    expect(await queue.runIssueContext(contextJob())).toEqual({ status: "timeout" });
    expect(await queue.runRuleConflictCheck(conflictJob())).toEqual({ status: "timeout" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("fila fora ou resposta fora do formato: timeout; o log não leva a URL do Redis nem o texto da spec", async () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const broken = runnerOf(async () => {
      throw new Error("connect ECONNREFUSED redis://usuario:senha-secreta@redis:6379");
    });
    const job = { ...conflictJob(), text: "texto-da-spec-que-nao-pode-vazar" };
    expect(await broken.queue.runRuleConflictCheck(job)).toEqual({ status: "timeout" });
    expect(await broken.queue.runIssueContext(contextJob())).toEqual({ status: "timeout" });
    for (const answer of [
      null,
      "ok",
      {},
      { status: "qualquer" },
      { status: "ok" },
      { status: "ok", conflicts: "x" },
      { status: "ok", conflicts: [{ ...conflict, severity: "grave" }] },
      { status: "ok", conflicts: [{ ...conflict, ruleVersion: "3" }] },
    ]) {
      const odd = runnerOf(async () => answer);
      expect(await odd.queue.runRuleConflictCheck(job), JSON.stringify(answer)).toEqual({
        status: "timeout",
      });
    }
    for (const answer of [
      { status: "ok" },
      { status: "ok", description: 7, comments: [] },
      { status: "ok", description: "x", comments: [{ author: "a", body: 1, createdAt: "x" }] },
    ]) {
      const odd = runnerOf(async () => answer);
      expect(await odd.queue.runIssueContext(contextJob()), JSON.stringify(answer)).toEqual({
        status: "timeout",
      });
    }
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).not.toContain("senha-secreta");
    expect(logged).not.toContain("texto-da-spec-que-nao-pode-vazar");
  });

  it("sem quem espere (fila não configurada), tudo vira timeout", async () => {
    const queue = new BullWorkflowQueue(noQueue);
    expect(await queue.runIssueContext(contextJob())).toEqual({ status: "timeout" });
    expect(await queue.runRuleConflictCheck(conflictJob())).toEqual({ status: "timeout" });
  });

  it("os prazos vêm do ambiente; o da validação fica abaixo dos 30 s do cliente do MCP server", () => {
    const base = { DATABASE_URL: "postgres://localhost/x" };
    expect(loadConfig(base).issueContextWaitMs).toBe(8_000);
    expect(loadConfig(base).ruleConflictWaitMs).toBe(25_000);
    expect(loadConfig({ ...base, ISSUE_CONTEXT_WAIT_MS: "1500" }).issueContextWaitMs).toBe(1_500);
    expect(loadConfig({ ...base, RULE_CONFLICT_WAIT_MS: "29000" }).ruleConflictWaitMs).toBe(29_000);
    for (const value of ["0", "-1", "abc", "30000", "60000"]) {
      expect(() => loadConfig({ ...base, RULE_CONFLICT_WAIT_MS: value }), value).toThrow(
        "RULE_CONFLICT_WAIT_MS",
      );
    }
    expect(() => loadConfig({ ...base, ISSUE_CONTEXT_WAIT_MS: "0" })).toThrow(
      "ISSUE_CONTEXT_WAIT_MS",
    );
  });
});

describe("BullWorkflowQueue.forRedis: fila conflicts de verdade (Redis local)", () => {
  const prefix = `test-conflicts-${uuidv7()}`;
  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  let apiRedis: Redis;
  let workerRedis: Redis;
  let workers: Worker[];
  let queue: BullWorkflowQueue;

  beforeAll(async () => {
    apiRedis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
    workerRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    workers = [
      new Worker(
        CONFLICTS_QUEUE,
        async (job) => {
          const { text } = job.data as { text: string };
          if (text === "falha") throw new Error("falhou");
          return { status: "ok", conflicts: [] };
        },
        { connection: workerRedis, prefix },
      ),
      new Worker(
        WORKFLOW_QUEUE,
        async () => ({ status: "ok", description: "Descrição lida.", comments: [] }),
        { connection: workerRedis, prefix },
      ),
    ];
    await Promise.all(workers.map((worker) => worker.waitUntilReady()));
    queue = BullWorkflowQueue.forRedis(apiRedis, prefix, {
      intakeWaitMs: 5_000,
      contextWaitMs: 5_000,
      conflictWaitMs: 5_000,
    });
  });

  afterAll(async () => {
    await queue.close();
    await Promise.all(workers.map((worker) => worker.close()));
    const keys = await workerRedis.keys(`${prefix}:*`);
    if (keys.length > 0) await workerRedis.del(...keys);
    apiRedis.disconnect();
    workerRedis.disconnect();
  });

  const job = (text: string) => ({
    tenantId: uuidv7(),
    issueId: uuidv7(),
    repositoryId: uuidv7(),
    subject: "spec" as const,
    text,
  });

  it("as duas filas respondem pela mesma instância, em pedidos seguidos e alternados", async () => {
    expect(await queue.runRuleConflictCheck(job("# Spec"))).toEqual({
      status: "ok",
      conflicts: [],
    });
    expect(await queue.runIssueContext({ tenantId: uuidv7(), issueId: uuidv7() })).toEqual({
      status: "ok",
      description: "Descrição lida.",
      comments: [],
    });
    expect(await queue.runRuleConflictCheck(job("# Spec 2"))).toEqual({
      status: "ok",
      conflicts: [],
    });
  }, 20_000);

  it("resultado lido: o job sai do Redis na hora, com os dados e o resultado (conteúdo do tenant)", async () => {
    // `skipMetasUpdate`: esta `Queue` só lê; sem isso, ela regravaria o tamanho do histórico de eventos.
    const inspect = (name: string) =>
      new Queue(name, { connection: workerRedis, prefix, skipMetasUpdate: true });
    const conflicts = inspect(CONFLICTS_QUEUE);
    const workflow = inspect(WORKFLOW_QUEUE);
    try {
      expect(await queue.runRuleConflictCheck(job("# Spec lida"))).toMatchObject({ status: "ok" });
      expect(await queue.runIssueContext({ tenantId: uuidv7(), issueId: uuidv7() })).toMatchObject({
        status: "ok",
      });
      for (const q of [conflicts, workflow]) {
        expect(await q.getJobCountByTypes("completed", "failed", "wait", "active")).toBe(0);
      }
      // O histórico de eventos da fila `conflicts` (o fim do job leva o resultado) fica curto.
      expect(await workerRedis.hget(`${prefix}:${CONFLICTS_QUEUE}:meta`, "opts.maxLenEvents")).toBe(
        String(CONFLICTS_EVENTS_MAX_LEN),
      );
    } finally {
      await conflicts.close();
      await workflow.close();
    }
  }, 20_000);

  it("job que falha no worker vira timeout, sem esperar o prazo inteiro", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const started = Date.now();
    expect(await queue.runRuleConflictCheck(job("falha"))).toEqual({ status: "timeout" });
    expect(Date.now() - started).toBeLessThan(4_000);
    // O job falho também sai (o texto julgado estava nos dados).
    const inspect = new Queue(CONFLICTS_QUEUE, {
      connection: workerRedis,
      prefix,
      skipMetasUpdate: true,
    });
    try {
      expect(await inspect.getJobCountByTypes("failed")).toBe(0);
    } finally {
      await inspect.close();
    }
  }, 20_000);

  it("worker parado: estourado o prazo, o job sai da fila com o texto (nada fica esperando no Redis)", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    // Outro prefixo, sem worker: o job fica em `wait` até a API desistir.
    const idlePrefix = `${prefix}-parado`;
    const idle = BullWorkflowQueue.forRedis(apiRedis, idlePrefix, { conflictWaitMs: 300 });
    const inspect = new Queue(CONFLICTS_QUEUE, { connection: workerRedis, prefix: idlePrefix });
    try {
      expect(await idle.runRuleConflictCheck(job("# Spec sem worker"))).toEqual({
        status: "timeout",
      });
      await expect
        .poll(() => inspect.getJobCountByTypes("wait", "delayed"), { timeout: 5_000 })
        .toBe(0);
    } finally {
      await idle.close();
      await inspect.close();
      const keys = await workerRedis.keys(`${idlePrefix}:*`);
      if (keys.length > 0) await workerRedis.del(...keys);
    }
  }, 20_000);
});
