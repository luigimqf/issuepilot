// Feature 011 (correção da segunda revisão): limite por usuário da validação de conflito. Cada texto novo é uma
// chamada paga à Claude API (o veredito guardado só vale para o mesmo texto); a pré-checagem
// (`POST /rule-conflict-checks`) e o `save_spec` contam no mesmo limite.
import { SPEC_MESSAGES } from "@issue-pilot/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, createTestApp, type TestApp } from "./helpers.js";
import {
  generating,
  healthyTenant,
  resetQueue,
  save,
  task,
  versionBody,
  type SpecFixture,
} from "./spec-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({
    config: (c) => ({ ...c, rateLimits: { ...c.rateLimits, ruleConflictPerUserPerMinute: 2 } }),
  });
});
afterAll(() => t.close());
beforeEach(() => resetQueue(t));

const check = (f: SpecFixture, issueKey: string) =>
  call(t.baseUrl, "POST", "/rule-conflict-checks", {
    token: f.dev,
    body: { issueKey, repositoryId: f.repositoryId, subject: "spec", text: "# Spec" },
  });

describe("validação de conflito: limite por usuário", () => {
  it("pré-checagem e save_spec contam juntos; acima do limite, 429 com o texto da spec, sem chamar o worker", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    // Recusa de conteúdo vem antes da validação: não gasta o limite.
    const invalid = await save(
      t,
      f,
      issue.externalKey,
      versionBody(f, { planTasks: [task("T-1", ["AC-1"])] }),
    );
    expect(invalid.status, JSON.stringify(invalid.body)).toBe(400);

    expect((await check(f, issue.externalKey)).status).toBe(200);
    expect((await check(f, issue.externalKey)).status).toBe(200);
    const blocked = await save(t, f, issue.externalKey, versionBody(f));
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      code: "RATE_LIMITED",
      message: SPEC_MESSAGES.conflictCheckRateLimited,
    });
    expect((await check(f, issue.externalKey)).status).toBe(429);
    // O worker só recebeu as duas validações dentro do limite; nada foi gravado.
    expect(t.workflowQueue.conflictChecks).toHaveLength(2);
    const spec = await call(t.baseUrl, "GET", `/issues/${issue.externalKey}/spec`, {
      token: f.dev,
    });
    expect(spec.status).toBe(404);
  });
});
