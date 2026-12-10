// Feature 009 (revisão independente): o worker enfileira `issue.sync` com um job por tarefa. Uma transição
// (o timeout de `spec_generating`) recomeça o job que espera nova tentativa; a varredura e o webhook não.
import { ISSUE_COMMENT_JOB, ISSUE_SYNC_JOB } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { describe, expect, it } from "vitest";
import {
  cancelIssueComment,
  enqueueIssueComment,
  enqueueIssueSync,
  type IssueSyncQueue,
} from "../src/workflow/enqueue.js";

function fakeQueue(state: string) {
  const calls: string[] = [];
  const queue: IssueSyncQueue = {
    add: async (name, _data, opts) => {
      calls.push(`add ${name} ${String(opts?.jobId)} ${String(opts?.attempts)}`);
      return undefined as never;
    },
    getJobState: async () => state as never,
    remove: async (jobId) => {
      calls.push(`remove ${jobId}`);
      return 1;
    },
  };
  return { calls, queue };
}

describe("enqueueIssueSync (worker)", () => {
  const job = { tenantId: uuidv7(), issueId: uuidv7() };
  const id = `issue-sync-${job.issueId}`;

  it("com restart e job esperando nova tentativa: retira e enfileira de novo, com as 8 tentativas", async () => {
    const { calls, queue } = fakeQueue("delayed");
    await enqueueIssueSync(queue, job, { restart: true });
    expect(calls).toEqual([`remove ${id}`, `add ${ISSUE_SYNC_JOB} ${id} 8`]);
  });

  it.each(["active", "waiting", "unknown"])(
    "com restart e job %s: só enfileira (o id barra a repetição)",
    async (state) => {
      const { calls, queue } = fakeQueue(state);
      await enqueueIssueSync(queue, job, { restart: true });
      expect(calls).toEqual([`add ${ISSUE_SYNC_JOB} ${id} 8`]);
    },
  );

  it("sem restart (varredura, webhook): nunca retira o job que espera, senão as tentativas não se esgotam", async () => {
    const { calls, queue } = fakeQueue("delayed");
    await enqueueIssueSync(queue, job);
    expect(calls).toEqual([`add ${ISSUE_SYNC_JOB} ${id} 8`]);
  });
});

describe("enqueueIssueComment (worker, feature 010)", () => {
  it("um job por comentário, com a espera de 5 s e as 8 tentativas do comentário pedido pela API", async () => {
    const added: Array<{ name: string; data: unknown; opts: Record<string, unknown> }> = [];
    const job = {
      tenantId: uuidv7(),
      issueId: uuidv7(),
      commentId: uuidv7(),
      body: "Faltam os campos.",
    };
    await enqueueIssueComment(
      {
        add: async (name, data, opts) => {
          added.push({ name, data, opts: { ...opts } });
          return undefined as never;
        },
      },
      job,
    );
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      name: ISSUE_COMMENT_JOB,
      data: job,
      opts: { jobId: `issue-comment-${job.commentId}`, attempts: 8, delay: 5000 },
    });
  });
});

describe("cancelIssueComment (worker, feature 010)", () => {
  const job = { tenantId: uuidv7(), issueId: uuidv7(), commentId: uuidv7(), body: "Faltam." };

  it("retira o job do comentário pelo id enquanto ele espera os 5 s antes de rodar", async () => {
    const { calls, queue } = fakeQueue("delayed");
    await cancelIssueComment(queue, job);
    expect(calls).toEqual([`remove issue-comment-${job.commentId}`]);
  });

  it.each(["active", "completed", "unknown"])("job %s: não retira", async (state) => {
    const { calls, queue } = fakeQueue(state);
    await cancelIssueComment(queue, job);
    expect(calls).toEqual([]);
  });
});
