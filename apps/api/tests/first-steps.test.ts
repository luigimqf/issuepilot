// Primeiros passos (feature 016, RF-030): passos pelas permissões, fatos do usuário, marcar e dispensar.
import { firstStepsSchema } from "@issue-pilot/contracts";
import { identityRepo } from "@issue-pilot/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  issueCliToken,
  seedTenant,
  type SeededTenant,
  type SeededUser,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const newTenant = (): Promise<SeededTenant> =>
  seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      ana: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
      bia: { roles: [{ roleKey: "developer" }] },
      caio: { roles: [{ roleKey: "auditor" }] },
    },
  });

const steps = async (user: SeededUser) => {
  const res = await call(t.baseUrl, "GET", "/me/first-steps", { token: user.token });
  expect(res.status).toBe(200);
  return firstStepsSchema.parse(res.body);
};
const acknowledge = (user: SeededUser, step: string) =>
  call(t.baseUrl, "POST", `/me/first-steps/${step}/acknowledge`, { token: user.token });

describe("GET /me/first-steps", () => {
  it("Developer só num projeto: os três passos do CLI, com o que já foi feito", async () => {
    const tenant = await newTenant();
    const ana = tenant.users.ana!;
    expect(await steps(ana)).toEqual({
      visible: true,
      steps: [
        { id: "link_jira_account", done: false, informative: false },
        { id: "install_plugin", done: false, informative: false },
        { id: "check_repository", done: false, informative: true },
      ],
    });
    await t.db.withTenant(tenant.id, (tx) =>
      identityRepo.setTrackerAccount(tx, ana.id, { accountId: "acc-1", accountName: "Ana" }),
    );
    const issued = await issueCliToken(t.baseUrl, ana.token);
    expect((await steps(ana)).steps.map((step) => step.done)).toEqual([true, true, false]);

    // Token revogado deixa de contar.
    await call(t.baseUrl, "DELETE", `/cli/tokens/${issued.id}`, { token: ana.token });
    expect((await steps(ana)).steps[1]).toMatchObject({ id: "install_plugin", done: false });
  });

  it("Tenant Admin: nada durante o onboarding; depois, os passos das permissões dele", async () => {
    const tenant = await newTenant();
    const admin = tenant.users.admin!;
    expect((await steps(admin)).visible).toBe(false);
    await call(t.baseUrl, "PATCH", "/tenant", {
      token: admin.token,
      body: { onboardingStep: "done" },
    });
    const after = await steps(admin);
    expect(after.visible).toBe(true);
    expect(after.steps.map((step) => step.id)).toEqual([
      "review_rules",
      "review_issue_templates",
      "review_pending_approvals",
      "review_audit",
    ]);
  });

  // Feature 015 (pendência da 016, P4): quem tem `audit.read` ganha o passo da Auditoria.
  it("Auditor: o passo da Auditoria, que ele marca como feito; o Developer não o tem", async () => {
    const tenant = await newTenant();
    const caio = tenant.users.caio!;
    expect(await steps(caio)).toEqual({
      visible: true,
      steps: [{ id: "review_audit", done: false, informative: true }],
    });
    const marked = await acknowledge(caio, "review_audit");
    expect(marked.status).toBe(200);
    expect(firstStepsSchema.parse(marked.body)).toEqual({
      visible: false,
      steps: [{ id: "review_audit", done: true, informative: true }],
    });
    expect((await acknowledge(tenant.users.ana!, "review_audit")).status).toBe(404);
  });
});

describe("marcar e dispensar", () => {
  it("marca só passo informativo que cabe ao usuário", async () => {
    const tenant = await newTenant();
    const ana = tenant.users.ana!;
    const marked = await acknowledge(ana, "check_repository");
    expect(marked.status).toBe(200);
    expect(firstStepsSchema.parse(marked.body).steps[2]).toMatchObject({ done: true });
    expect((await acknowledge(ana, "check_repository")).status).toBe(200);
    expect((await acknowledge(ana, "link_jira_account")).status).toBe(400);
    expect((await acknowledge(ana, "passo_inventado")).status).toBe(400);
    expect((await acknowledge(ana, "review_rules")).status).toBe(404);
    const row = await t.db.withTenant(tenant.id, (tx) => identityRepo.findUserById(tx, ana.id));
    expect(row!.firstStepsAcknowledged).toEqual(["check_repository"]);
  });

  it("dispensar vale só para quem dispensou", async () => {
    const tenant = await newTenant();
    const res = await call(t.baseUrl, "POST", "/me/first-steps/dismiss", {
      token: tenant.users.ana!.token,
    });
    expect(res.status).toBe(204);
    expect((await steps(tenant.users.ana!)).visible).toBe(false);
    expect((await steps(tenant.users.bia!)).visible).toBe(true);
  });
});
