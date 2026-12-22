// O domínio (packages/domain) e o contrato (packages/contracts) mantêm o mesmo catálogo de permissões e papéis.
import * as contracts from "@issue-pilot/contracts";
import {
  EVENT_TYPES,
  PROJECT_PAYLOAD_EVENT_TYPES,
  RULE_EVENT_TYPES,
  TENANT_ONLY_EVENT_TYPES,
} from "@issue-pilot/db";
import * as domain from "@issue-pilot/domain";
import { missingMarkdownSections, TRACKER_OPT_IN_LABEL } from "@issue-pilot/integrations";
import { describe, expect, it } from "vitest";

describe("catálogo de identidade: domínio = contrato", () => {
  it("permissões", () => {
    expect([...domain.PERMISSIONS]).toEqual([...contracts.PERMISSIONS]);
  });

  it("papéis", () => {
    expect([...domain.ROLE_KEYS]).toEqual([...contracts.ROLE_KEYS]);
  });
});

describe("primeiros passos: domínio = contrato (feature 016)", () => {
  it("ids, na mesma ordem", () => {
    expect([...domain.FIRST_STEP_IDS]).toEqual([...contracts.FIRST_STEP_IDS]);
  });
});

describe("tipos de evento: domínio = contrato (feature 015)", () => {
  it("o mesmo catálogo, na mesma ordem, e um rótulo para cada tipo", () => {
    expect([...domain.DOMAIN_EVENT_TYPES]).toEqual([...contracts.AUDIT_EVENT_TYPES]);
    // `packages/db` não depende do domínio: `appendEvent` aceita a cópia dele da mesma lista.
    expect([...EVENT_TYPES]).toEqual([...domain.DOMAIN_EVENT_TYPES]);
    expect(Object.keys(contracts.AUDIT_EVENT_LABELS)).toEqual([...domain.DOMAIN_EVENT_TYPES]);
    for (const type of domain.DOMAIN_EVENT_TYPES)
      expect(contracts.AUDIT_EVENT_LABELS[type], type).toMatch(/\S/);
  });

  it("os grupos do escopo da auditoria são os mesmos no domínio e no banco", () => {
    // A regra existe por extenso no domínio (`canSeeAuditEvent`) e em SQL no repositório (`visibleTo`).
    expect([...PROJECT_PAYLOAD_EVENT_TYPES]).toEqual([...domain.PROJECT_PAYLOAD_EVENT_TYPES]);
    expect([...RULE_EVENT_TYPES]).toEqual([...domain.RULE_EVENT_TYPES]);
    expect([...TENANT_ONLY_EVENT_TYPES]).toEqual([...domain.TENANT_ONLY_EVENT_TYPES]);
  });

  it("o filtro de ator aceita os agentes do plugin", () => {
    for (const agent of domain.AGENT_NAMES)
      expect(contracts.auditEventListQuerySchema.safeParse({ actorId: agent }).success).toBe(true);
  });
});

describe("quality gates: domínio = contrato (feature 013)", () => {
  it("gates, resultados e severidades, na mesma ordem, e o texto do estado errado", () => {
    expect([...domain.GATE_AGENTS]).toEqual([...contracts.GATE_AGENTS]);
    expect([...domain.GATE_RESULTS]).toEqual([...contracts.GATE_RESULTS]);
    expect([...domain.GATE_FINDING_SEVERITIES]).toEqual([...contracts.GATE_FINDING_SEVERITIES]);
    expect(domain.IMPLEMENTATION_WRONG_STATE_MESSAGE).toBe(contracts.GATE_MESSAGES.wrongState);
  });

  it("cada gate tem um agente do plugin com o mesmo nome", () => {
    for (const gate of contracts.GATE_AGENTS) {
      expect([...contracts.AGENT_NAMES]).toContain(contracts.gateAgentName(gate));
    }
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
      ["ready", "spec_approved"],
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

describe("entrada na pipeline: domínio = contrato = integrações (feature 010)", () => {
  it("resultados da DoR e textos dos comentários ao PO", () => {
    expect([...domain.DOR_RESULTS]).toEqual([...contracts.DOR_RESULTS]);
    const fields = ["Contexto", "Critérios de aceite"];
    expect(domain.INTAKE_COMMENTS.dorMissing(fields)).toBe(
      contracts.ISSUE_INTAKE_MESSAGES.dorMissingComment(fields),
    );
    expect(domain.INTAKE_COMMENTS.noTemplate("Spike")).toBe(
      contracts.ISSUE_INTAKE_MESSAGES.noTemplate("Spike"),
    );
    expect(domain.INTAKE_COMMENTS.unsupportedType("Epic")).toBe(
      contracts.ISSUE_INTAKE_MESSAGES.unsupportedType("Epic"),
    );
  });

  it("a label de opt-in é a mesma no domínio e no handler do webhook", () => {
    expect(TRACKER_OPT_IN_LABEL).toBe(domain.OPT_IN_LABEL);
  });

  it("o rótulo do template é comparado do mesmo jeito no domínio, no contrato e na leitura das seções", () => {
    const typed = "  criterios de ACEITE ";
    expect(domain.normalizeFieldLabel(typed)).toBe(
      domain.normalizeFieldLabel("Critérios de aceite"),
    );
    expect(missingMarkdownSections(`## ${typed.trim()}\nPaga.`, ["Critérios de aceite"])).toEqual(
      [],
    );
    const field = (key: string, label: string) => ({ key, label, required: true });
    expect(
      contracts.issueTemplateInputSchema.safeParse({
        issueType: "bug",
        fields: [field("a", "Critérios de aceite"), field("b", typed)],
      }).success,
    ).toBe(false);
  });

  it("os estados de checkpoint do contrato existem na máquina de estados", () => {
    for (const state of Object.keys(contracts.CHECKPOINT_BY_STATE)) {
      expect(domain.ISSUE_STATES).toContain(state);
    }
  });
});

describe("catálogo da spec: domínio = contrato (feature 011)", () => {
  it("seções obrigatórias, status das tarefas do plano, assuntos da checagem e limites do contexto", () => {
    expect([...domain.SPEC_SECTION_TITLES]).toEqual([...contracts.SPEC_SECTION_TITLES]);
    expect([...domain.PLAN_TASK_STATUSES]).toEqual([...contracts.PLAN_TASK_STATUSES]);
    expect([...domain.RULE_CONFLICT_SUBJECTS]).toEqual([...contracts.RULE_CONFLICT_SUBJECTS]);
    expect(domain.ISSUE_CONTEXT_LIMITS).toEqual(contracts.ISSUE_CONTEXT_LIMITS);
  });

  it("textos das recusas de conteúdo e do estado errado", () => {
    const d = domain.SPEC_VALIDATION_MESSAGES;
    const c = contracts.SPEC_MESSAGES;
    expect(d.missingSections(["Plano", "Histórico"])).toBe(
      c.missingSections(["Plano", "Histórico"]),
    );
    expect(d.uncoveredCriterion("AC-2")).toBe(c.uncoveredCriterion("AC-2"));
    expect(d.unknownCriterion("T-1", "AC-9")).toBe(c.unknownCriterion("T-1", "AC-9"));
    expect(d.taskCodeReused("T-3")).toBe(c.taskCodeReused("T-3"));
    expect(d.duplicateCriterion("AC-1")).toBe(c.duplicateCriterion("AC-1"));
    expect(d.duplicateTask("T-1")).toBe(c.duplicateTask("T-1"));
    expect(d.addIncomplete("T-2")).toBe(c.addIncomplete("T-2"));
    expect(d.unknownTask("T-7")).toBe(c.unknownTask("T-7"));
    expect(d.alreadyInvalidated("T-3")).toBe(c.alreadyInvalidated("T-3"));
    expect(domain.SPEC_WRONG_STATE_MESSAGE).toBe(c.wrongState);
  });

  it("o veredito da checagem usa os valores do contrato", () => {
    const verdicts: string[] = [...contracts.RULE_CONFLICT_VERDICTS];
    for (const severity of ["blocker", "warning", "info"] as const) {
      expect(verdicts).toContain(domain.ruleConflictVerdict([{ severity }]));
    }
  });
});

describe("PR e revisão: domínio = contrato (feature 014)", () => {
  it("estados do PR, na mesma ordem, e o tamanho do texto de um feedback", () => {
    expect([...domain.PULL_REQUEST_STATES]).toEqual([...contracts.PULL_REQUEST_STATES]);
    expect(domain.REVIEW_FEEDBACK_LIMIT).toBe(contracts.FEEDBACK_LIMITS.body);
  });

  it("o texto de um feedback do revisor cabe no schema do feedback, mesmo cortado", () => {
    const text = domain.reviewFeedbackBody({ body: "x".repeat(50_000), comments: [] });
    expect(text.length).toBeLessThanOrEqual(contracts.FEEDBACK_LIMITS.body);
  });

  it("os checkpoints de feedback do domínio são os do contrato", () => {
    const states: Record<string, string> = {
      ...domain.FEEDBACK_CHECKPOINT_STATES,
      pull_request: "pr_draft",
    };
    for (const checkpoint of contracts.CHECKPOINTS)
      expect(states[checkpoint], checkpoint).toBeDefined();
  });
});
