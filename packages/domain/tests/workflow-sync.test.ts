import { describe, expect, it } from "vitest";
import {
  ISSUE_SYNC_JOB,
  ISSUE_SYNC_JOB_OPTIONS,
  issueCommentJobId,
  issueSyncJobId,
  isInSync,
  planExternalSync,
  SYNC_MAX_ATTEMPTS,
  SYNC_MAX_BACKOFF_MS,
  syncBackoffMs,
  WORKFLOW_QUEUE,
  webhookEventsJobId,
  type EffectiveStatusMapping,
} from "../src/index.js";

const entry = (
  state: EffectiveStatusMapping["state"],
  externalStatus: string | null,
  labels: string[],
): EffectiveStatusMapping => ({
  state,
  externalStatus,
  externalStatusName: externalStatus ? `Status ${externalStatus}` : null,
  labels,
  source: "tenant",
});

const MAPPING = [
  entry("spec_review", null, ["ip:spec-review"]),
  entry("spec_approved", "10004", ["ip:spec-approved"]),
  entry("quality_check", null, ["ip:quality-check"]),
  entry("implementing", "3", ["ip:implementing", "em-andamento"]),
];

describe("planExternalSync", () => {
  it("status e label do estado atual; labels dos outros estados saem; as demais ficam", () => {
    const plan = planExternalSync({
      state: "spec_approved",
      mapping: MAPPING,
      current: { statusId: "10001", labels: ["issue-pilot", "ip:spec-review", "backend"] },
    });
    expect(plan).toEqual({
      statusId: "10004",
      transition: true,
      labels: ["issue-pilot", "backend", "ip:spec-approved"],
      setLabels: true,
    });
  });

  it("estado sem status mapeado: só as labels, o status não muda", () => {
    const plan = planExternalSync({
      state: "quality_check",
      mapping: MAPPING,
      current: { statusId: "3", labels: ["ip:implementing", "em-andamento"] },
    });
    expect(plan).toEqual({
      statusId: null,
      transition: false,
      labels: ["ip:quality-check"],
      setLabels: true,
    });
  });

  it("já em dia: nada a aplicar", () => {
    const current = { statusId: "3", labels: ["issue-pilot", "ip:implementing", "em-andamento"] };
    const plan = planExternalSync({ state: "implementing", mapping: MAPPING, current });
    expect(plan).toMatchObject({ transition: false, setLabels: false, statusId: "3" });
    expect(isInSync({ state: "implementing", mapping: MAPPING, current })).toBe(true);
  });

  it("divergência de status ou de labels é detectada", () => {
    expect(
      isInSync({
        state: "implementing",
        mapping: MAPPING,
        current: { statusId: "10003", labels: ["ip:implementing", "em-andamento"] },
      }),
    ).toBe(false);
    expect(
      isInSync({
        state: "implementing",
        mapping: MAPPING,
        current: { statusId: "3", labels: ["em-andamento"] },
      }),
    ).toBe(false);
  });

  it("estado sem linha no mapeamento: tira as labels dos outros estados e não mexe no status", () => {
    const plan = planExternalSync({
      state: "done",
      mapping: MAPPING,
      current: { statusId: "3", labels: ["ip:implementing", "backend"] },
    });
    expect(plan).toEqual({
      statusId: null,
      transition: false,
      labels: ["backend"],
      setLabels: true,
    });
  });
});

describe("tentativas e jobs", () => {
  it("8 tentativas, espera de 1 min que dobra até o teto de 1 h", () => {
    expect(SYNC_MAX_ATTEMPTS).toBe(8);
    expect(SYNC_MAX_BACKOFF_MS).toBe(60 * 60_000);
    const minutes = [1, 2, 3, 4, 5, 6, 7].map((attempt) => syncBackoffMs(attempt, 60_000) / 60_000);
    expect(minutes).toEqual([1, 2, 4, 8, 16, 32, 60]);
    expect(syncBackoffMs(1, 200)).toBe(200);
    expect(syncBackoffMs(30, 60_000)).toBe(SYNC_MAX_BACKOFF_MS);
  });

  it("fila, opções e ids", () => {
    expect(WORKFLOW_QUEUE).toBe("workflow");
    expect(ISSUE_SYNC_JOB).toBe("issue.sync");
    expect(ISSUE_SYNC_JOB_OPTIONS).toMatchObject({
      attempts: 8,
      backoff: { type: "custom" },
      removeOnComplete: true,
      removeOnFail: true,
    });
    const tenantId = "018f4c1e-0000-7000-8000-000000000001";
    const issueId = "018f4c1e-0000-7000-8000-000000000002";
    expect(issueSyncJobId({ tenantId, issueId })).toBe(`issue-sync-${issueId}`);
    expect(issueCommentJobId({ tenantId, issueId, commentId: "c1", body: "x" })).toBe(
      "issue-comment-c1",
    );
    expect(
      webhookEventsJobId({ tenantId, deliveryRowId: "d1", provider: "jira", events: [] }),
    ).toBe("webhook-d1");
    // O BullMQ não aceita ":" no id do job.
    expect(issueSyncJobId({ tenantId, issueId })).not.toContain(":");
  });
});
