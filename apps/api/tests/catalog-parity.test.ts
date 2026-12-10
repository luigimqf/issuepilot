// O domínio (packages/domain) e o contrato (packages/contracts) mantêm o mesmo catálogo de permissões e papéis.
import * as contracts from "@issue-pilot/contracts";
import * as domain from "@issue-pilot/domain";
import { describe, expect, it } from "vitest";

describe("catálogo de identidade: domínio = contrato", () => {
  it("permissões", () => {
    expect([...domain.PERMISSIONS]).toEqual([...contracts.PERMISSIONS]);
  });

  it("papéis", () => {
    expect([...domain.ROLE_KEYS]).toEqual([...contracts.ROLE_KEYS]);
  });
});

describe("catálogo do CLI: domínio = contrato (feature 007)", () => {
  it("agentes do plugin, motivos de revogação e alfabeto do código", () => {
    expect([...domain.AGENT_NAMES]).toEqual([...contracts.AGENT_NAMES]);
    const reasons: domain.CliTokenRevokeReason[] = [...contracts.CLI_TOKEN_REVOKE_REASONS];
    expect(reasons).toEqual(["self", "admin", "user_deactivated"]);
    expect(domain.formatUserCode(new Uint8Array(8))).toMatch(
      new RegExp(contracts.USER_CODE_PATTERN),
    );
  });
});

describe("catálogo de templates de tarefa: domínio = contrato (feature 004)", () => {
  it("tipos de tarefa e nomes de exibição", () => {
    expect([...domain.ISSUE_TYPES]).toEqual([...contracts.ISSUE_TYPES]);
    expect(domain.ISSUE_TYPE_LABELS).toEqual(contracts.ISSUE_TYPE_LABELS);
  });
});

describe("catálogo de regras: domínio = contrato (feature 005)", () => {
  it("status, severidades, categorias, escopos e ações de decisão", () => {
    expect([...domain.RULE_STATUSES]).toEqual([...contracts.RULE_STATUSES]);
    expect([...domain.RULE_SEVERITIES]).toEqual([...contracts.RULE_SEVERITIES]);
    expect([...domain.RULE_CATEGORIES]).toEqual([...contracts.RULE_CATEGORIES]);
    expect([...domain.SCOPE_TYPES]).toEqual([...contracts.SCOPE_TYPES]);
    expect([...domain.RULE_DECISION_ACTIONS]).toEqual([...contracts.RULE_DECISION_ACTIONS]);
  });

  it("rótulos de severidade e de categoria", () => {
    expect(domain.RULE_SEVERITY_LABELS).toEqual(contracts.RULE_SEVERITY_LABELS);
    expect(domain.RULE_CATEGORY_LABELS).toEqual(contracts.RULE_CATEGORY_LABELS);
  });
});

describe("catálogo da base de conhecimento: domínio = contrato (feature 006)", () => {
  it("tipos de documento e status da ingestão", () => {
    expect([...domain.KNOWLEDGE_DOC_TYPES]).toEqual([...contracts.KNOWLEDGE_DOC_TYPES]);
    expect([...domain.INGESTION_STATUSES]).toEqual([...contracts.INGESTION_STATUSES]);
  });

  it("rótulos dos tipos e dos status", () => {
    expect(domain.KNOWLEDGE_DOC_TYPE_LABELS).toEqual(contracts.KNOWLEDGE_DOC_TYPE_LABELS);
    expect(domain.INGESTION_STATUS_LABELS).toEqual(contracts.INGESTION_STATUS_LABELS);
  });

  it("motivos de falha da ingestão", () => {
    expect(domain.INGESTION_ERROR_MESSAGES).toEqual({
      noText: contracts.KNOWLEDGE_MESSAGES.noText,
      emptyFile: contracts.KNOWLEDGE_MESSAGES.emptyFile,
      unreadable: contracts.KNOWLEDGE_MESSAGES.unreadable,
      failed: contracts.KNOWLEDGE_MESSAGES.ingestionFailed,
    });
  });
});

describe("catálogo da saúde da configuração: domínio = contrato (feature 008)", () => {
  it("grupos, rótulos e a ordem geral das checagens", () => {
    expect([...domain.HEALTH_GROUPS]).toEqual([...contracts.HEALTH_GROUPS]);
    expect(domain.HEALTH_GROUP_LABELS).toEqual(contracts.HEALTH_GROUP_LABELS);
    expect([...domain.HEALTH_CHECK_ORDER]).toEqual([...contracts.HEALTH_CHECK_ORDER]);
    for (const key of domain.HEALTH_CHECK_ORDER) {
      expect(domain.healthCheckPriority(key)).toBe(contracts.healthCheckPriority(key));
    }
  });

  it("as checagens locais do plugin são as que o servidor não calcula, com o mesmo grupo", () => {
    const local = Object.values(contracts.LOCAL_HEALTH_CHECKS);
    expect(local.map((check) => check.key).sort()).toEqual(
      [...domain.LOCAL_HEALTH_CHECK_KEYS].sort(),
    );
    const server = domain.HEALTH_CHECK_CATALOG.map((check) => check.key as string);
    expect([...server, ...local.map((check) => check.key)].sort()).toEqual(
      [...domain.HEALTH_CHECK_ORDER].sort(),
    );
    // O catálogo do servidor segue a ordem geral.
    const positions = server.map((key) => domain.HEALTH_CHECK_ORDER.indexOf(key as never));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    for (const check of local) expect(contracts.HEALTH_GROUPS).toContain(check.group);
  });

  it("seções do CLAUDE.md e os textos de bloqueio", () => {
    expect([...domain.CLAUDE_MD_REQUIRED_SECTIONS]).toEqual([
      ...contracts.CLAUDE_MD_REQUIRED_SECTIONS,
    ]);
    expect(domain.CONFIG_INCOMPLETE_MESSAGE).toBe(contracts.CONFIG_HEALTH_MESSAGES.blocking);
    expect([...domain.ONBOARDING_WIZARD_STEPS, "done"]).toEqual([...contracts.ONBOARDING_STEPS]);
  });
});

describe("textos das transições: domínio = contrato (feature 009)", () => {
  it("409 INVALID_TRANSITION e 403 de outro ator", () => {
    // A API responde com os textos do domínio; o MCP server compara com os de contracts.
    for (const [from, to] of [
      ["ready", "implementing"],
      ["in_code_review", "done"],
    ] as const) {
      expect(domain.invalidTransitionMessage(from, to)).toBe(
        contracts.WORKFLOW_MESSAGES.invalidTransition(from, to),
      );
    }
    expect(domain.TRANSITION_ACTOR_NOT_ALLOWED_MESSAGE).toBe(
      contracts.WORKFLOW_MESSAGES.actorNotAllowed,
    );
  });
});
