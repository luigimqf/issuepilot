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
