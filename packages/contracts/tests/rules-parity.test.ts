import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (regras, feature 005).

const pairs: ParityPair[] = [
  ["#/components/schemas/ScopeType", contracts.scopeTypeSchema, "output"],
  ["#/components/schemas/RuleStatus", contracts.ruleStatusSchema, "output"],
  ["#/components/schemas/RuleSeverity", contracts.ruleSeveritySchema, "output"],
  ["#/components/schemas/RuleCategory", contracts.ruleCategorySchema, "output"],
  ["#/components/schemas/RuleConsistencyWarning", contracts.ruleConsistencyWarningSchema, "output"],
  ["#/components/schemas/Rule", contracts.ruleSchema, "output"],
  ["#/components/schemas/RuleVersion", contracts.ruleVersionSchema, "output"],
  ["#/components/schemas/RuleInput", contracts.ruleInputSchema, "input"],
  [ok("/rules", "get"), contracts.ruleListSchema, "output"],
  [body("/rules", "post"), contracts.ruleInputSchema, "input"],
  [ok("/rules", "post", "201"), contracts.ruleSchema, "output"],
  [ok("/rules/{ruleId}", "get"), contracts.ruleSchema, "output"],
  [body("/rules/{ruleId}", "patch"), contracts.ruleInputSchema, "input"],
  [ok("/rules/{ruleId}", "patch"), contracts.ruleSchema, "output"],
  [body("/rules/{ruleId}/decision", "post"), contracts.ruleDecisionSchema, "input"],
  [ok("/rules/{ruleId}/decision", "post"), contracts.ruleSchema, "output"],
  [ok("/rules/{ruleId}/versions", "get"), contracts.ruleVersionListSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (regras, feature 005)", () => {
  it.each(pairs)("%s", expectParity);
});

const PROJECT_ID = "0193a1b2-0000-7000-8000-000000000001";

const rule = (extra: Record<string, unknown> = {}) => ({
  title: "Nunca registrar dados pessoais em logs",
  description: "Logs não podem conter CPF, e-mail ou telefone.",
  category: "compliance",
  severity: "blocker",
  scopeType: "tenant",
  ...extra,
});

const messages = (value: unknown): string[] => {
  const result = contracts.ruleInputSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};
const accepts = (value: unknown) => contracts.ruleInputSchema.safeParse(value).success;

describe("entrada da regra", () => {
  it("aceita uma regra de tenant, apara textos e devolve scopeId nulo", () => {
    const parsed = contracts.ruleInputSchema.parse(
      rule({ title: "  Nunca registrar dados pessoais em logs ", description: " Sem CPF. " }),
    );
    expect(parsed.title).toBe("Nunca registrar dados pessoais em logs");
    expect(parsed.description).toBe("Sem CPF.");
    expect(parsed.scopeId).toBeNull();
  });

  it("sem título (ausente, vazio ou só espaços)", () => {
    const { title: _title, ...withoutTitle } = rule();
    expect(messages(withoutTitle)).toEqual(["Informe o título da regra."]);
    expect(messages(rule({ title: "" }))).toEqual(["Informe o título da regra."]);
    expect(messages(rule({ title: "   " }))).toEqual(["Informe o título da regra."]);
  });

  it("título curto demais tem texto próprio", () => {
    expect(messages(rule({ title: "ab" }))).toEqual(["O título precisa ter ao menos 3 caracteres."]);
    expect(messages(rule({ title: " a " }))).toEqual(["O título precisa ter ao menos 3 caracteres."]);
  });

  it("escopo de projeto sem projeto", () => {
    expect(messages(rule({ scopeType: "project" }))).toEqual(["Escolha o projeto em que a regra vale."]);
    expect(messages(rule({ scopeType: "project", scopeId: null }))).toEqual([
      "Escolha o projeto em que a regra vale.",
    ]);
    expect(accepts(rule({ scopeType: "project", scopeId: PROJECT_ID }))).toBe(true);
  });

  it("escopo de repositório sem repositório", () => {
    expect(messages(rule({ scopeType: "repository" }))).toEqual([
      "Escolha o repositório em que a regra vale.",
    ]);
    expect(accepts(rule({ scopeType: "repository", scopeId: PROJECT_ID }))).toBe(true);
  });

  it("o problema do escopo aponta scopeId", () => {
    const result = contracts.ruleInputSchema.safeParse(rule({ scopeType: "project" }));
    expect(result.error?.issues[0]?.path).toEqual(["scopeId"]);
  });

  it("escopo de tenant não aceita scopeId", () => {
    expect(accepts(rule({ scopeType: "tenant", scopeId: PROJECT_ID }))).toBe(false);
  });

  it("limites e enums", () => {
    expect(accepts(rule({ title: "ab" }))).toBe(false);
    expect(accepts(rule({ title: "abc" }))).toBe(true);
    expect(accepts(rule({ title: "x".repeat(200) }))).toBe(true);
    expect(accepts(rule({ title: "x".repeat(201) }))).toBe(false);
    expect(accepts(rule({ description: "   " }))).toBe(false);
    expect(accepts(rule({ description: "x".repeat(10000) }))).toBe(true);
    expect(accepts(rule({ description: "x".repeat(10001) }))).toBe(false);
    expect(accepts(rule({ category: "legal" }))).toBe(false);
    expect(accepts(rule({ severity: "critical" }))).toBe(false);
    expect(accepts(rule({ scopeType: "team" }))).toBe(false);
    expect(accepts(rule({ scopeType: "project", scopeId: "x" }))).toBe(false);
  });
});

describe("consulta e decisão", () => {
  it("lista: filtros, paginação padrão e uuid", () => {
    const parsed = contracts.listRulesQuerySchema.parse({ status: "suggested", severity: "blocker" });
    expect(parsed).toMatchObject({ status: "suggested", severity: "blocker", page: 1, pageSize: 20 });
    expect(contracts.listRulesQuerySchema.safeParse({ status: "open" }).success).toBe(false);
    expect(contracts.listRulesQuerySchema.safeParse({ effectiveForRepositoryId: "x" }).success).toBe(false);
  });

  it("effectiveForRepositoryId só combina com status active", () => {
    const query = (status?: string) =>
      contracts.listRulesQuerySchema.safeParse({ effectiveForRepositoryId: PROJECT_ID, status }).success;
    expect(query()).toBe(true);
    expect(query("active")).toBe(true);
    expect(query("archived")).toBe(false);
    expect(query("suggested")).toBe(false);
  });

  it("decisão aceita só as três ações", () => {
    for (const action of ["approve", "reject", "archive"]) {
      expect(contracts.ruleDecisionSchema.safeParse({ action }).success).toBe(true);
    }
    expect(contracts.ruleDecisionSchema.safeParse({ action: "delete" }).success).toBe(false);
    expect(contracts.ruleDecisionSchema.safeParse({}).success).toBe(false);
  });
});

describe("textos da spec (regras)", () => {
  it("mensagens", () => {
    const m = contracts.RULE_MESSAGES;
    expect(m.created).toBe("Regra criada.");
    expect(m.noTitle).toBe("Informe o título da regra.");
    expect(m.noProject).toBe("Escolha o projeto em que a regra vale.");
    expect(m.severityHelp).toBe(
      "Bloqueante impede spec, feedback e merge. Aviso exige justificativa. Informativa só orienta.",
    );
    expect(m.suggestedTab(3)).toBe("Sugeridas pela IA (3)");
    expect(m.conflictWarning("X", 2)).toBe("Possível conflito com a regra X (v2).");
  });

  it("catálogos e rótulos", () => {
    expect([...contracts.RULE_STATUSES]).toEqual(["suggested", "active", "rejected", "archived"]);
    expect([...contracts.RULE_SEVERITIES]).toEqual(["blocker", "warning", "info"]);
    expect([...contracts.RULE_CATEGORIES]).toEqual(["compliance", "security", "architecture", "code", "business"]);
    expect([...contracts.SCOPE_TYPES]).toEqual(["tenant", "project", "repository"]);
    expect(contracts.RULE_SEVERITY_LABELS).toEqual({ blocker: "Bloqueante", warning: "Aviso", info: "Informativa" });
    expect(contracts.RULE_CATEGORY_LABELS).toEqual({
      compliance: "Compliance",
      security: "Segurança",
      architecture: "Arquitetura",
      code: "Código",
      business: "Negócio",
    });
  });
});
