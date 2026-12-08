import { describe, expect, it } from "vitest";
import { schedulersEnabled, syncSchedulers, type SchedulerQueue } from "../src/schedulers.js";

const specs = [
  {
    id: "knowledge.ingestion.sweep",
    pattern: "*/10 * * * *",
    jobName: "knowledge.ingestion.sweep",
  },
  { id: "rules.consistency.sweep", pattern: "30 4 * * *", jobName: "rules.consistency.sweep" },
];

function fakeQueue() {
  const calls: Array<[string, ...unknown[]]> = [];
  const queue: SchedulerQueue = {
    upsertJobScheduler: async (...args) => void calls.push(["upsert", ...args]),
    removeJobScheduler: async (id) => void calls.push(["remove", id]),
  };
  return { queue, calls };
}

describe("jobs agendados do worker", () => {
  it("ligados por padrão; off só com NODE_ENV=test", () => {
    expect(schedulersEnabled({})).toBe(true);
    expect(schedulersEnabled({ WORKER_SCHEDULERS: "on", NODE_ENV: "production" })).toBe(true);
    expect(schedulersEnabled({ WORKER_SCHEDULERS: "off", NODE_ENV: "test" })).toBe(false);
    expect(() => schedulersEnabled({ WORKER_SCHEDULERS: "off", NODE_ENV: "production" })).toThrow(
      "só é aceito com NODE_ENV=test",
    );
    expect(() => schedulersEnabled({ WORKER_SCHEDULERS: "off" })).toThrow();
    expect(() => schedulersEnabled({ WORKER_SCHEDULERS: "nao", NODE_ENV: "test" })).toThrow(
      "inválido",
    );
  });

  it("ligados: registra cada agendamento em UTC", async () => {
    const { queue, calls } = fakeQueue();
    await syncSchedulers(queue, specs, true);
    expect(calls).toEqual(
      specs.map((spec) => [
        "upsert",
        spec.id,
        { pattern: spec.pattern, tz: "UTC" },
        { name: spec.jobName },
      ]),
    );
  });

  it("desligados: remove os agendamentos que uma execução anterior deixou no Redis", async () => {
    const { queue, calls } = fakeQueue();
    await syncSchedulers(queue, specs, false);
    expect(calls).toEqual(specs.map((spec) => ["remove", spec.id]));
  });
});
