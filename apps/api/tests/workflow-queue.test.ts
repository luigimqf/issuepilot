// Feature 009: a API enfileira na fila `workflow` (BullMQ) a sincronização com o issue tracker, os
// comentários e os eventos de webhook.
import { Logger } from "@nestjs/common";
import { ISSUE_COMMENT_JOB, ISSUE_SYNC_JOB, WEBHOOK_EVENTS_JOB } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BullWorkflowQueue, type JobQueue } from "../src/infra/queues.js";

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
