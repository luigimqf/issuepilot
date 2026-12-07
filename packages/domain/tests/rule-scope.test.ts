import { describe, expect, it } from "vitest";
import {
  canManageRuleScope,
  canReadRuleScope,
  ruleAppliesToRepository,
  rulesCanApplyTogether,
  type EffectivePermission,
  type RuleScope,
} from "../src/index.js";

const PAGAMENTOS = "project-pagamentos";
const CHECKOUT = "project-checkout";
const PAYMENTS_REPO = "repo-payments";
const WEB_REPO = "repo-web";
const CHECKOUT_REPO = "repo-checkout";

const tenant: RuleScope = { scopeType: "tenant", scopeId: null, projectId: null };
const project = (id: string): RuleScope => ({ scopeType: "project", scopeId: id, projectId: id });
const repository = (id: string, projectId: string | null): RuleScope => ({
  scopeType: "repository",
  scopeId: id,
  projectId,
});

describe("ruleAppliesToRepository (regras efetivas)", () => {
  const payments = { id: PAYMENTS_REPO, projectId: PAGAMENTOS };

  it("regra de tenant, do projeto do repositório e do próprio repositório valem", () => {
    expect(ruleAppliesToRepository(tenant, payments)).toBe(true);
    expect(ruleAppliesToRepository(project(PAGAMENTOS), payments)).toBe(true);
    expect(ruleAppliesToRepository(repository(PAYMENTS_REPO, PAGAMENTOS), payments)).toBe(true);
  });

  it("regra de outro projeto e de outro repositório não valem", () => {
    expect(ruleAppliesToRepository(project(CHECKOUT), payments)).toBe(false);
    expect(ruleAppliesToRepository(repository(WEB_REPO, PAGAMENTOS), payments)).toBe(false);
    expect(ruleAppliesToRepository(repository(CHECKOUT_REPO, CHECKOUT), payments)).toBe(false);
  });
});

describe("rulesCanApplyTogether (conjunto comparado pela checagem de consistência)", () => {
  const together = (a: RuleScope, b: RuleScope) => {
    expect(rulesCanApplyTogether(a, b)).toBe(rulesCanApplyTogether(b, a));
    return rulesCanApplyTogether(a, b);
  };

  it("tenant × qualquer uma", () => {
    expect(together(tenant, tenant)).toBe(true);
    expect(together(tenant, project(PAGAMENTOS))).toBe(true);
    expect(together(tenant, repository(WEB_REPO, PAGAMENTOS))).toBe(true);
  });

  it("projeto × o próprio projeto e os repositórios dele", () => {
    expect(together(project(PAGAMENTOS), project(PAGAMENTOS))).toBe(true);
    expect(together(project(PAGAMENTOS), repository(WEB_REPO, PAGAMENTOS))).toBe(true);
  });

  it("dois projetos diferentes, ou projeto × repositório de outro projeto, não", () => {
    expect(together(project(PAGAMENTOS), project(CHECKOUT))).toBe(false);
    expect(together(project(PAGAMENTOS), repository(CHECKOUT_REPO, CHECKOUT))).toBe(false);
  });

  it("repositório × o próprio repositório; dois repositórios, mesmo do mesmo projeto, não", () => {
    expect(together(repository(WEB_REPO, PAGAMENTOS), repository(WEB_REPO, PAGAMENTOS))).toBe(true);
    expect(together(repository(WEB_REPO, PAGAMENTOS), repository(PAYMENTS_REPO, PAGAMENTOS))).toBe(
      false,
    );
  });

  it("repositório desvinculado (sem projeto) só combina com tenant e com ele mesmo", () => {
    const orphan = repository(WEB_REPO, null);
    expect(together(orphan, tenant)).toBe(true);
    expect(together(orphan, project(PAGAMENTOS))).toBe(false);
  });
});

const grant = (permission: EffectivePermission["permission"], projectId: string | null = null) => ({
  permission,
  projectId,
});

describe("canManageRuleScope (rules.manage no escopo da regra)", () => {
  const tenantWide = [grant("rules.manage")];
  const restricted = [grant("rules.manage", PAGAMENTOS)];

  it("permissão no tenant inteiro gerencia tudo", () => {
    for (const scope of [
      tenant,
      project(CHECKOUT),
      repository(WEB_REPO, PAGAMENTOS),
      repository(WEB_REPO, null),
    ]) {
      expect(canManageRuleScope(tenantWide, scope)).toBe(true);
    }
  });

  it("restrita ao projeto: só o projeto e os repositórios dele, nunca regra de tenant", () => {
    expect(canManageRuleScope(restricted, project(PAGAMENTOS))).toBe(true);
    expect(canManageRuleScope(restricted, repository(WEB_REPO, PAGAMENTOS))).toBe(true);
    expect(canManageRuleScope(restricted, tenant)).toBe(false);
    expect(canManageRuleScope(restricted, project(CHECKOUT))).toBe(false);
    expect(canManageRuleScope(restricted, repository(CHECKOUT_REPO, CHECKOUT))).toBe(false);
    expect(canManageRuleScope(restricted, repository(WEB_REPO, null))).toBe(false);
  });

  it("outra permissão não serve", () => {
    expect(canManageRuleScope([grant("projects.manage")], tenant)).toBe(false);
    expect(canManageRuleScope([], tenant)).toBe(false);
  });
});

describe("canReadRuleScope (leitura pela visibilidade do projeto)", () => {
  const developerInPagamentos = [grant("pipeline.execute", PAGAMENTOS)];
  const poTenantWide = [grant("knowledge.upload")];

  it("regra de tenant é lida por qualquer usuário", () => {
    expect(canReadRuleScope(developerInPagamentos, tenant)).toBe(true);
    expect(canReadRuleScope([], tenant)).toBe(true);
  });

  it("regra de projeto e de repositório só por quem enxerga o projeto", () => {
    expect(canReadRuleScope(developerInPagamentos, project(PAGAMENTOS))).toBe(true);
    expect(canReadRuleScope(developerInPagamentos, repository(WEB_REPO, PAGAMENTOS))).toBe(true);
    expect(canReadRuleScope(developerInPagamentos, project(CHECKOUT))).toBe(false);
    expect(canReadRuleScope(developerInPagamentos, repository(CHECKOUT_REPO, CHECKOUT))).toBe(
      false,
    );
    expect(canReadRuleScope(poTenantWide, project(CHECKOUT))).toBe(true);
  });

  it("regra de repositório desvinculado só por quem enxerga todos os projetos", () => {
    expect(canReadRuleScope(poTenantWide, repository(WEB_REPO, null))).toBe(true);
    expect(canReadRuleScope(developerInPagamentos, repository(WEB_REPO, null))).toBe(false);
  });
});
