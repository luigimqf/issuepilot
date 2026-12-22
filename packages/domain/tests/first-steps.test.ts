import { describe, expect, it } from "vitest";
import {
  BASE_ROLES,
  FIRST_STEP_IDS,
  firstStepsFor,
  isInformativeStep,
  type EffectivePermission,
  type FirstStepsFacts,
  type RoleKey,
} from "../src/index.js";

const permissionsOf = (role: RoleKey, projectId: string | null = null): EffectivePermission[] =>
  BASE_ROLES[role].permissions.map((permission) => ({ permission, projectId }));

const facts = (overrides: Partial<FirstStepsFacts> = {}): FirstStepsFacts => ({
  trackerAccountLinked: false,
  hasActiveCliToken: false,
  acknowledged: [],
  dismissed: false,
  onboardingStep: "done",
  ...overrides,
});

const ids = (permissions: EffectivePermission[], f = facts()) =>
  firstStepsFor(permissions, f).steps.map((step) => step.id);

const CLI = ["link_jira_account", "install_plugin", "check_repository"];
const MANAGE = ["review_rules", "review_issue_templates", "review_pending_approvals"];

describe("primeiros passos (feature 016)", () => {
  it.each<[RoleKey, string[]]>([
    ["developer", CLI],
    ["tech_lead", [...CLI, ...MANAGE, "review_audit"]],
    ["po", ["review_issue_templates", "review_pending_approvals"]],
    ["tenant_admin", [...MANAGE, "review_audit"]],
    // Feature 015: quem tem `audit.read` ganha o passo da Auditoria.
    ["auditor", ["review_audit"]],
  ])("%s", (role, expected) => {
    expect(ids(permissionsOf(role))).toEqual(expected);
    expect(firstStepsFor(permissionsOf(role), facts()).visible).toBe(expected.length > 0);
  });

  it("vale a permissão num projeto só; dois papéis dão a união, sem repetição e na ordem", () => {
    expect(ids(permissionsOf("developer", "p1"))).toEqual(CLI);
    expect(ids([...permissionsOf("po", "p1"), ...permissionsOf("tech_lead", "p2")])).toEqual([
      ...FIRST_STEP_IDS,
    ]);
  });

  it("conta e token de CLI saem do estado do usuário; os informativos, do que a pessoa marcou", () => {
    const { steps } = firstStepsFor(
      permissionsOf("tech_lead"),
      facts({
        trackerAccountLinked: true,
        // Marcar não vale para passo que sai do estado do usuário.
        acknowledged: ["review_rules", "install_plugin", "passo_que_nao_existe"],
      }),
    );
    expect(steps.filter((step) => step.done).map((step) => step.id)).toEqual([
      "link_jira_account",
      "review_rules",
    ]);
    expect(steps.filter((step) => !step.informative).map((step) => step.id)).toEqual([
      "link_jira_account",
      "install_plugin",
    ]);
    expect(isInformativeStep("install_plugin")).toBe(false);
    expect(isInformativeStep("review_rules")).toBe(true);
    expect(isInformativeStep("review_audit")).toBe(true);
  });

  it("some quando tudo está feito ou dispensado, e volta se um passo automático deixar de valer", () => {
    const done = facts({
      trackerAccountLinked: true,
      hasActiveCliToken: true,
      acknowledged: ["check_repository"],
    });
    const dev = permissionsOf("developer");
    expect(firstStepsFor(dev, done).visible).toBe(false);
    expect(firstStepsFor(dev, { ...done, hasActiveCliToken: false }).visible).toBe(true);
    expect(firstStepsFor(dev, { ...done, hasActiveCliToken: false, dismissed: true }).visible).toBe(
      false,
    );
  });

  it("não aparece com o assistente de onboarding aberto para a pessoa", () => {
    const admin = permissionsOf("tenant_admin");
    expect(firstStepsFor(admin, facts({ onboardingStep: null })).visible).toBe(false);
    expect(firstStepsFor(admin, facts({ onboardingStep: "users" })).visible).toBe(false);
    expect(firstStepsFor(admin, facts({ onboardingStep: "done" })).visible).toBe(true);
    // Quem não vê o assistente não espera por ele.
    expect(firstStepsFor(permissionsOf("developer"), facts({ onboardingStep: null })).visible).toBe(
      true,
    );
  });
});
