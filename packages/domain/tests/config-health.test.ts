import { describe, expect, it } from "vitest";
import {
  comparePluginVersion,
  evaluateConfigHealth,
  HEALTH_CHECK_CATALOG,
  hasBlockingPending,
  isPluginVersionSupported,
  type HealthCheckResult,
  type HealthSnapshot,
  type RepositoryHealthSnapshot,
} from "../src/index.js";

const REPO: RepositoryHealthSnapshot = {
  id: "018f4c1e-0000-7000-8000-0000000000a1",
  fullName: "acme/payments",
  claudeMd: { status: "valid", missingSections: [] },
  claudeMdConflicts: [],
  profile: {
    stack: "Node",
    testCommand: "pnpm test",
    lintCommand: "pnpm lint",
    buildCommand: "pnpm build",
  },
};

/** Tudo ok, na forma do repositório (plugin). */
function healthy(overrides: Partial<HealthSnapshot> = {}): HealthSnapshot {
  return {
    appUrl: "https://app.test",
    plugin: { version: "0.2.0", minVersion: "0.1.0" },
    integrations: {
      issueTracker: { status: "connected", missingScopes: [] },
      git: { status: "connected", missingScopes: [] },
    },
    statusMappingMissingStates: [],
    staleMappedStatuses: [],
    issueTrackerWebhookMissing: false,
    rules: { activeCount: 2, conflicts: [] },
    failedDocuments: 0,
    templates: { missingTypes: [], hasRequiredField: true },
    definitionOfReadyCount: 1,
    project: { id: "018f4c1e-0000-7000-8000-0000000000b1", missingConventions: [] },
    repositories: [REPO],
    ...overrides,
  };
}

const byKey = (checks: HealthCheckResult[], key: string) => checks.filter((c) => c.key === key);
const one = (checks: HealthCheckResult[], key: string) => {
  const found = byKey(checks, key);
  expect(found, key).toHaveLength(1);
  return found[0]!;
};

describe("saúde da configuração: tudo ok", () => {
  const checks = evaluateConfigHealth(healthy());

  it("todos os itens ok, sem próximo passo nem tela", () => {
    expect(checks.length).toBeGreaterThan(15);
    for (const check of checks) {
      expect(check.status, check.key).toBe("ok");
      expect(check.message).toBe(check.title);
      expect(check.nextStep).toBeNull();
      expect(check.resolveUrl).toBeNull();
    }
    expect(hasBlockingPending(checks)).toBe(false);
  });

  it("vem na ordem do catálogo, com a prioridade pela posição", () => {
    const priorities = checks.map((c) => c.priority);
    expect(priorities).toEqual([...priorities].sort((a, b) => a - b));
    for (const check of checks) {
      const index = HEALTH_CHECK_CATALOG.findIndex((entry) => entry.key === check.key);
      expect(index, check.key).toBeGreaterThanOrEqual(0);
      expect(check.blocking).toBe(HEALTH_CHECK_CATALOG[index]!.blocking);
      expect(check.group).toBe(HEALTH_CHECK_CATALOG[index]!.group);
    }
  });

  it("itens do repositório levam o repositório; os do tenant, não", () => {
    expect(one(checks, "claude_md.present").repositoryFullName).toBe("acme/payments");
    expect(one(checks, "integrations.git_connected").repositoryId).toBeNull();
  });
});

describe("formas do relatório", () => {
  it("sem projeto: só as checagens do tenant", () => {
    const checks = evaluateConfigHealth(
      healthy({ project: undefined, repositories: [], plugin: undefined }),
    );
    const groups = new Set(checks.map((c) => c.group));
    expect(groups.has("claude_md")).toBe(false);
    expect(groups.has("project_profile")).toBe(false);
    expect(groups.has("plugin_environment")).toBe(false);
    expect(groups.has("integrations")).toBe(true);
  });

  it("projeto com dois repositórios: um conjunto de itens por repositório", () => {
    const other = {
      ...REPO,
      id: "018f4c1e-0000-7000-8000-0000000000a2",
      fullName: "acme/checkout",
    };
    const checks = evaluateConfigHealth(healthy({ repositories: [REPO, other] }));
    expect(byKey(checks, "claude_md.present").map((c) => c.repositoryFullName)).toEqual([
      "acme/checkout",
      "acme/payments",
    ]);
    expect(byKey(checks, "project_profile.conventions")).toHaveLength(1);
  });
});

describe("bloqueantes", () => {
  it("Jira e GitHub não conectados", () => {
    const checks = evaluateConfigHealth(
      healthy({
        integrations: { issueTracker: null, git: { status: "disconnected", missingScopes: [] } },
      }),
    );
    const jira = one(checks, "integrations.issue_tracker_connected");
    expect(jira).toMatchObject({
      status: "missing",
      blocking: true,
      message: "O Jira não está conectado.",
      nextStep: "Conecte o Jira em Integrações.",
      resolveUrl: "https://app.test/integracoes",
    });
    expect(one(checks, "integrations.git_connected").status).toBe("missing");
    // Sem conexão não há o que dizer de credenciais nem de escopos.
    expect(byKey(checks, "integrations.git_credentials")).toHaveLength(0);
    expect(byKey(checks, "integrations.git_scopes")).toHaveLength(0);
    expect(hasBlockingPending(checks)).toBe(true);
  });

  it("CLAUDE.md ausente, ainda não verificado e incompleto", () => {
    const withClaudeMd = (claudeMd: RepositoryHealthSnapshot["claudeMd"]) =>
      evaluateConfigHealth(healthy({ repositories: [{ ...REPO, claudeMd }] }));

    const missing = withClaudeMd({ status: "missing", missingSections: [] });
    expect(one(missing, "claude_md.present")).toMatchObject({
      status: "missing",
      message: "O repositório acme/payments não tem CLAUDE.md na raiz do branch padrão.",
      resolveUrl: "https://app.test/projetos",
    });
    // Sem arquivo não há seções nem conflito a conferir.
    expect(byKey(missing, "claude_md.sections")).toHaveLength(0);

    const unknown = withClaudeMd({ status: "unknown", missingSections: [] });
    expect(one(unknown, "claude_md.present")).toMatchObject({
      status: "missing",
      message: "O CLAUDE.md de acme/payments ainda não foi verificado.",
      nextStep: 'Abra Projetos e use "Revalidar" no repositório.',
    });

    const invalid = withClaudeMd({
      status: "invalid",
      missingSections: ["Arquitetura e pastas", "Exemplos de referência"],
    });
    expect(one(invalid, "claude_md.present").status).toBe("ok");
    expect(one(invalid, "claude_md.sections")).toMatchObject({
      status: "missing",
      blocking: true,
      message:
        "CLAUDE.md incompleto em acme/payments: faltam Arquitetura e pastas, Exemplos de referência.",
    });
  });

  it("comando de teste ausente no perfil efetivo", () => {
    const checks = evaluateConfigHealth(
      healthy({ repositories: [{ ...REPO, profile: { ...REPO.profile, testCommand: null } }] }),
    );
    expect(one(checks, "project_profile.test_command")).toMatchObject({
      status: "missing",
      blocking: true,
      message: "O perfil de acme/payments não tem comando de teste.",
    });
  });

  it("plugin abaixo da versão mínima", () => {
    const checks = evaluateConfigHealth(
      healthy({ plugin: { version: "0.0.9", minVersion: "0.1.0" } }),
    );
    expect(one(checks, "plugin.version")).toMatchObject({
      status: "missing",
      blocking: true,
      message: "Atualize o plugin Issue-Pilot para a versão 0.1.0 ou superior.",
      resolveUrl: null,
    });
  });
});

describe("avisos", () => {
  it("credenciais com erro e escopos faltando", () => {
    const checks = evaluateConfigHealth(
      healthy({
        integrations: {
          issueTracker: { status: "error", missingScopes: ["manage:jira-webhook"] },
          git: { status: "connected", missingScopes: ["pull_requests:write"] },
        },
      }),
    );
    expect(one(checks, "integrations.issue_tracker_connected").status).toBe("ok");
    expect(one(checks, "integrations.issue_tracker_credentials")).toMatchObject({
      status: "warning",
      blocking: false,
    });
    expect(one(checks, "integrations.issue_tracker_scopes").message).toBe(
      "A conexão com o Jira não tem todas as permissões necessárias: manage:jira-webhook.",
    );
    expect(one(checks, "integrations.git_scopes").message).toContain("pull_requests:write");
    expect(hasBlockingPending(checks)).toBe(false);
  });

  it("mapeamento sem todos os estados", () => {
    const checks = evaluateConfigHealth(
      healthy({ statusMappingMissingStates: ["done", "escalated"] }),
    );
    expect(one(checks, "integrations.status_mapping")).toMatchObject({
      status: "warning",
      message:
        "O mapeamento de status não cobre todos os estados da pipeline: Concluída, Escalada.",
      resolveUrl: "https://app.test/mapeamento-de-status",
    });
  });

  it("status mapeado que não existe mais no Jira: aviso que cita o primeiro status", () => {
    expect(one(evaluateConfigHealth(healthy()), "integrations.status_sync")).toMatchObject({
      status: "ok",
      title: "Status do Jira em dia",
      message: "Status do Jira em dia",
      blocking: false,
      nextStep: null,
    });
    const checks = evaluateConfigHealth(
      healthy({ staleMappedStatuses: ["Aprovado", "Em homologação"] }),
    );
    expect(one(checks, "integrations.status_sync")).toMatchObject({
      status: "warning",
      blocking: false,
      message: 'Mapeamento de status desatualizado: o status "Aprovado" não existe mais no Jira.',
      nextStep: "Atualize o mapeamento em Mapeamento de status.",
      resolveUrl: "https://app.test/mapeamento-de-status",
    });
    const keys = checks.map((c) => c.key);
    expect(keys.indexOf("integrations.status_sync")).toBe(
      keys.indexOf("integrations.status_mapping") + 1,
    );
  });

  it("Jira conectado sem webhook registrado: aviso logo depois das permissões", () => {
    expect(
      one(evaluateConfigHealth(healthy()), "integrations.issue_tracker_webhook"),
    ).toMatchObject({
      status: "ok",
      title: "Avisos do Jira",
      message: "Avisos do Jira",
      blocking: false,
      nextStep: null,
    });
    const checks = evaluateConfigHealth(healthy({ issueTrackerWebhookMissing: true }));
    expect(one(checks, "integrations.issue_tracker_webhook")).toMatchObject({
      status: "warning",
      blocking: false,
      message: "O Jira não está avisando sobre as mudanças nas tarefas.",
      nextStep:
        "Salve de novo a chave do Jira de um projeto em Projetos. Se o aviso continuar, reconecte o Jira em Integrações.",
      resolveUrl: "https://app.test/projetos",
    });
    const keys = checks.map((c) => c.key);
    expect(keys.indexOf("integrations.issue_tracker_webhook")).toBe(
      keys.indexOf("integrations.git_scopes") + 1,
    );
    // Sem o Jira conectado, o item não aparece (como credenciais e permissões).
    const disconnected = evaluateConfigHealth(
      healthy({
        issueTrackerWebhookMissing: true,
        integrations: { issueTracker: null, git: { status: "connected", missingScopes: [] } },
      }),
    );
    expect(byKey(disconnected, "integrations.issue_tracker_webhook")).toEqual([]);
  });

  it("CLAUDE.md em conflito com regra: um item por achado, citando regra e versão", () => {
    const checks = evaluateConfigHealth(
      healthy({
        repositories: [
          {
            ...REPO,
            claudeMdConflicts: [
              {
                ruleTitle: "Toda rota pública exige autenticação",
                ruleVersion: 3,
                explanation: "O arquivo libera /public.",
              },
              { ruleTitle: "Sem ORM", ruleVersion: 1, explanation: "O arquivo manda usar ORM." },
            ],
          },
        ],
      }),
    );
    const conflicts = byKey(checks, "claude_md.rule_conflicts");
    expect(conflicts).toHaveLength(2);
    expect(conflicts[0]).toMatchObject({
      status: "warning",
      blocking: false,
      message:
        'O CLAUDE.md de acme/payments conflita com a regra "Toda rota pública exige autenticação" (versão 3): O arquivo libera /public.',
      resolveUrl: "https://app.test/regras",
    });
  });

  it("perfil sem stack, lint, build e convenções", () => {
    const checks = evaluateConfigHealth(
      healthy({
        project: {
          id: "018f4c1e-0000-7000-8000-0000000000b1",
          missingConventions: ["branch", "PR"],
        },
        repositories: [
          {
            ...REPO,
            profile: { stack: " ", testCommand: "pnpm test", lintCommand: null, buildCommand: "" },
          },
        ],
      }),
    );
    for (const key of [
      "project_profile.stack",
      "project_profile.lint_command",
      "project_profile.build_command",
    ]) {
      expect(one(checks, key)).toMatchObject({ status: "warning", blocking: false });
    }
    expect(one(checks, "project_profile.conventions").message).toBe(
      "O perfil do projeto não define: branch, PR.",
    );
  });

  it("regras, documentos e templates", () => {
    const checks = evaluateConfigHealth(
      healthy({
        rules: {
          activeCount: 0,
          conflicts: [{ aTitle: "A", aVersion: 1, bTitle: "B", bVersion: 2 }],
        },
        failedDocuments: 2,
        templates: { missingTypes: ["spike"], hasRequiredField: false },
        definitionOfReadyCount: 0,
      }),
    );
    expect(one(checks, "rules.active").status).toBe("warning");
    expect(one(checks, "rules.conflicts").message).toBe(
      'Há regras em conflito: "A" (versão 1) e "B" (versão 2).',
    );
    expect(one(checks, "knowledge.ingestion").message).toBe(
      "2 documento(s) da base de conhecimento com falha na indexação.",
    );
    expect(one(checks, "issue_templates.types")).toMatchObject({
      status: "warning",
      message: "Não há template de tarefa para: Spike.",
      resolveUrl:
        "https://app.test/templates-de-tarefa?projeto=018f4c1e-0000-7000-8000-0000000000b1",
    });
    expect(one(checks, "issue_templates.definition_of_ready").status).toBe("warning");
  });

  it("DoR vale com critério na empresa ou campo obrigatório no template", () => {
    const dor = (snapshot: Partial<HealthSnapshot>) =>
      one(evaluateConfigHealth(healthy(snapshot)), "issue_templates.definition_of_ready").status;
    expect(
      dor({ definitionOfReadyCount: 0, templates: { missingTypes: [], hasRequiredField: true } }),
    ).toBe("ok");
    expect(
      dor({ definitionOfReadyCount: 2, templates: { missingTypes: [], hasRequiredField: false } }),
    ).toBe("ok");
  });
});

describe("ordem", () => {
  it("bloqueante pendente vem antes de aviso, mesmo com prioridade maior", () => {
    const checks = evaluateConfigHealth(
      healthy({
        integrations: {
          issueTracker: { status: "error", missingScopes: [] },
          git: { status: "connected", missingScopes: [] },
        },
        templates: { missingTypes: ["spike"], hasRequiredField: true },
        repositories: [{ ...REPO, claudeMd: { status: "missing", missingSections: [] } }],
      }),
    );
    const keys = checks.map((c) => c.key);
    expect(keys[0]).toBe("claude_md.present");
    expect(keys.indexOf("integrations.issue_tracker_credentials")).toBeLessThan(
      keys.indexOf("issue_templates.types"),
    );
    // Depois dos bloqueantes pendentes, o resto segue a prioridade.
    const rest = checks.slice(1).map((c) => c.priority);
    expect(rest).toEqual([...rest].sort((a, b) => a - b));
  });
});

describe("versão do plugin", () => {
  it("compara x.y.z numericamente", () => {
    expect(comparePluginVersion("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(comparePluginVersion("1.0.0", "1.0.0")).toBe(0);
    expect(comparePluginVersion("0.1.9", "0.2.0")).toBeLessThan(0);
  });

  it("formato inválido conta como abaixo do mínimo", () => {
    expect(isPluginVersionSupported("0.2.0", "0.1.0")).toBe(true);
    expect(isPluginVersionSupported("0.1.0", "0.1.0")).toBe(true);
    expect(isPluginVersionSupported("0.0.9", "0.1.0")).toBe(false);
    for (const bad of ["", "1.0", "v1.0.0", "1.0.0-beta", "a.b.c", "1.0.0.0"]) {
      expect(isPluginVersionSupported(bad, "0.1.0"), bad).toBe(false);
      expect(comparePluginVersion(bad, "0.1.0")).toBeNull();
    }
  });
});
