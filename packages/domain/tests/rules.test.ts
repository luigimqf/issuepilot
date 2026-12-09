import { describe, expect, it } from "vitest";
import {
  canEditRule,
  decideRule,
  DomainError,
  RULE_CATEGORIES,
  RULE_CATEGORY_LABELS,
  RULE_DECISION_ACTIONS,
  RULE_SEVERITIES,
  RULE_SEVERITY_LABELS,
  RULE_STATUSES,
  ruleConsistencyJobId,
  ruleContentChanged,
  ruleContentChanges,
  ruleEventPayload,
  SCOPE_TYPES,
  type RuleContent,
  type RuleDecisionAction,
  type RuleStatus,
} from "../src/index.js";

const content = (extra: Partial<RuleContent> = {}): RuleContent => ({
  title: "Nunca registrar dados pessoais em logs",
  description: "Logs não podem conter CPF, e-mail ou telefone.",
  category: "compliance",
  severity: "blocker",
  ...extra,
});

describe("catálogos de regra", () => {
  it("status, severidades, categorias, escopos e ações", () => {
    expect([...RULE_STATUSES]).toEqual(["suggested", "active", "rejected", "archived"]);
    expect([...RULE_SEVERITIES]).toEqual(["blocker", "warning", "info"]);
    expect([...RULE_CATEGORIES]).toEqual([
      "compliance",
      "security",
      "architecture",
      "code",
      "business",
    ]);
    expect([...SCOPE_TYPES]).toEqual(["tenant", "project", "repository"]);
    expect([...RULE_DECISION_ACTIONS]).toEqual(["approve", "reject", "archive"]);
  });

  it("rótulos da spec", () => {
    expect(RULE_SEVERITY_LABELS).toEqual({
      blocker: "Bloqueante",
      warning: "Aviso",
      info: "Informativa",
    });
    expect(RULE_CATEGORY_LABELS).toEqual({
      compliance: "Compliance",
      security: "Segurança",
      architecture: "Arquitetura",
      code: "Código",
      business: "Negócio",
    });
  });
});

describe("decideRule (ciclo suggested → active | rejected, active → archived)", () => {
  const valid: Array<[RuleStatus, RuleDecisionAction, RuleStatus]> = [
    ["suggested", "approve", "active"],
    ["suggested", "reject", "rejected"],
    ["active", "archive", "archived"],
  ];

  it.each(valid)("%s + %s → %s", (status, action, next) => {
    expect(decideRule(status, action)).toBe(next);
  });

  const invalid = RULE_STATUSES.flatMap((status) =>
    RULE_DECISION_ACTIONS.filter(
      (action) => !valid.some(([s, a]) => s === status && a === action),
    ).map((action) => [status, action] as const),
  );

  it("as outras 9 combinações são recusadas", () => {
    expect(invalid).toHaveLength(9);
  });

  it.each(invalid)("%s + %s é recusada com CONFLICT", (status, action) => {
    let error: unknown;
    try {
      decideRule(status, action);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("CONFLICT");
  });
});

describe("edição", () => {
  it("só regra ativa é editável", () => {
    expect(RULE_STATUSES.filter(canEditRule)).toEqual(["active"]);
  });

  it("conteúdo igual não conta como mudança", () => {
    expect(ruleContentChanged(content(), content())).toBe(false);
    expect(ruleContentChanges(content(), content())).toEqual([]);
  });

  it.each([
    ["title", { title: "Outro título" }],
    ["description", { description: "Outra descrição." }],
    ["category", { category: "security" }],
    ["severity", { severity: "warning" }],
  ] as const)("mudança em %s conta", (field, change) => {
    expect(ruleContentChanged(content(), content(change))).toBe(true);
    expect(ruleContentChanges(content(), content(change))).toEqual([field]);
  });
});

describe("payload dos eventos de regra", () => {
  it("identifica a regra sem levar título nem descrição", () => {
    const payload = ruleEventPayload(
      {
        id: "rule-1",
        scopeType: "project",
        scopeId: "project-1",
        status: "active",
        currentVersion: 2,
        currentVersionId: "version-2",
        ...content(),
      },
      { changedFields: ["severity"] },
    );
    expect(payload).toEqual({
      ruleId: "rule-1",
      ruleVersionId: "version-2",
      version: 2,
      status: "active",
      scopeType: "project",
      scopeId: "project-1",
      category: "compliance",
      severity: "blocker",
      changedFields: ["severity"],
    });
    expect(JSON.stringify(payload)).not.toContain("dados pessoais");
    expect(JSON.stringify(payload)).not.toContain("CPF");
  });
});

describe("job de consistência", () => {
  it("um id por regra e versão, sem ':' (restrição do BullMQ)", () => {
    const id = ruleConsistencyJobId({ ruleId: "0193a1b2-0000-7000-8000-000000000001", version: 3 });
    expect(id).toBe("rule-consistency_0193a1b2-0000-7000-8000-000000000001_v3");
    expect(id).not.toContain(":");
  });
});

describe("job da checagem CLAUDE.md × regra (feature 008)", () => {
  it("ids e opções", async () => {
    const jobs = await import("../src/rules/jobs.js");
    expect(jobs.CLAUDE_MD_CONSISTENCY_CHECK_JOB).toBe("claude_md.consistency.check");
    // Enquanto espera, o job do arquivo é um por repositório: pushes seguidos viram um só.
    expect(
      jobs.claudeMdConsistencyJobId({
        tenantId: "t",
        repositoryId: "018f4c1e-0000-7000-8000-0000000000a1",
      }),
    ).toBe("claude-md-consistency_repo_018f4c1e-0000-7000-8000-0000000000a1");
    expect(
      jobs.claudeMdConsistencyJobId({
        tenantId: "t",
        ruleId: "018f4c1e-0000-7000-8000-0000000000c1",
        version: 4,
      }),
    ).toBe("claude-md-consistency_rule_018f4c1e-0000-7000-8000-0000000000c1_v4");
    expect(jobs.claudeMdConsistencyJobId({ tenantId: "t", repositoryId: "r" })).not.toContain(":");
    expect(jobs.CLAUDE_MD_CONSISTENCY_JOB_OPTIONS).toMatchObject({
      attempts: 3,
      removeOnComplete: true,
      removeOnFail: true,
    });
    expect(jobs.CLAUDE_MD_CONSISTENCY_DEFAULT_DELAY_MS).toBe(60_000);
    expect(jobs.isClaudeMdRepositoryJob({ tenantId: "t", repositoryId: "r" })).toBe(true);
    expect(jobs.isClaudeMdRepositoryJob({ tenantId: "t", ruleId: "r", version: 1 })).toBe(false);
  });
});
