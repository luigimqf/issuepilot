import { describe, expect, it } from "vitest";
import {
  companyProfileChanges,
  ISSUE_TYPE_LABELS,
  ISSUE_TYPES,
  issueTemplateEventPayload,
  issueTemplateFieldsChanged,
  normalizeFieldLabel,
  projectProfileChanges,
  renderIssueTemplateModel,
  repositoryProfileChanges,
  resolveRepositoryProfile,
  resolveEffectiveTemplates,
  validateIssueTemplateFields,
  type TemplateField,
} from "../src/index.js";

const field = (key: string, label: string, extra: Partial<TemplateField> = {}): TemplateField => ({
  key,
  label,
  required: true,
  help: null,
  example: null,
  ...extra,
});

describe("tipos de tarefa", () => {
  it("os 4 tipos do MVP, com o nome de exibição", () => {
    expect([...ISSUE_TYPES]).toEqual(["feature", "bug", "chore", "spike"]);
    expect(ISSUE_TYPE_LABELS).toEqual({
      feature: "Feature",
      bug: "Bug",
      chore: "Chore",
      spike: "Spike",
    });
  });
});

describe("validateIssueTemplateFields", () => {
  it("template válido não tem problemas", () => {
    expect(
      validateIssueTemplateFields([field("passos", "Passos"), field("ambiente", "Ambiente")]),
    ).toEqual([]);
  });

  it("sem campos", () => {
    expect(validateIssueTemplateFields([])).toEqual([{ problem: "no_fields", index: null }]);
  });

  it("chave repetida aponta o campo que repete", () => {
    expect(
      validateIssueTemplateFields([field("a", "A"), field("b", "B"), field("a", "C")]),
    ).toEqual([{ problem: "duplicate_key", index: 2 }]);
  });

  it("rótulo repetido, sem diferenciar maiúsculas nem espaços nas pontas", () => {
    expect(
      validateIssueTemplateFields([
        field("a", "Critérios de aceite"),
        field("b", " critérios de ACEITE "),
      ]),
    ).toEqual([{ problem: "duplicate_label", index: 1 }]);
  });

  it("chave e rótulo repetidos no mesmo campo geram os dois problemas", () => {
    expect(validateIssueTemplateFields([field("a", "A"), field("a", "a")])).toEqual([
      { problem: "duplicate_key", index: 1 },
      { problem: "duplicate_label", index: 1 },
    ]);
  });

  it("normalizeFieldLabel é a comparação da leitura das seções", () => {
    expect(normalizeFieldLabel("  Passos PARA Reproduzir ")).toBe("passos para reproduzir");
  });
});

describe("issueTemplateFieldsChanged", () => {
  const base = [
    field("passos", "Passos", { help: "Ajuda" }),
    field("ambiente", "Ambiente", { required: false }),
  ];

  it("campos iguais não contam (nulo e ausente são o mesmo)", () => {
    const same = [
      { key: "passos", label: "Passos", required: true, help: "Ajuda" },
      { key: "ambiente", label: "Ambiente", required: false, help: null, example: null },
    ];
    expect(issueTemplateFieldsChanged(base, same)).toBe(false);
  });

  it.each([
    ["obrigatório", [base[0]!, { ...base[1]!, required: true }]],
    ["ajuda", [{ ...base[0]!, help: "Outra" }, base[1]!]],
    ["exemplo", [{ ...base[0]!, example: "1. Abrir" }, base[1]!]],
    ["rótulo", [{ ...base[0]!, label: "Passos para reproduzir" }, base[1]!]],
    ["chave", [{ ...base[0]!, key: "passos_2" }, base[1]!]],
    ["ordem", [base[1]!, base[0]!]],
    ["quantidade", [base[0]!]],
  ])("mudança em %s conta", (_what, next) => {
    expect(issueTemplateFieldsChanged(base, next)).toBe(true);
  });
});

describe("resolveEffectiveTemplates", () => {
  const template = (issueType: (typeof ISSUE_TYPES)[number], projectId: string | null) => ({
    id: `${issueType}-${projectId ?? "tenant"}`,
    issueType,
    projectId,
  });

  it("um por tipo, na ordem dos tipos; o do projeto vence o do tenant", () => {
    const tenant = [template("spike", null), template("bug", null), template("feature", null)];
    const project = [template("bug", "p1")];
    expect(resolveEffectiveTemplates(tenant, project).map((t) => t.id)).toEqual([
      "feature-tenant",
      "bug-p1",
      "spike-tenant",
    ]);
  });

  it("só tenant, só projeto e nenhum", () => {
    expect(resolveEffectiveTemplates([template("bug", null)]).map((t) => t.id)).toEqual([
      "bug-tenant",
    ]);
    expect(resolveEffectiveTemplates([], [template("chore", "p1")]).map((t) => t.id)).toEqual([
      "chore-p1",
    ]);
    expect(resolveEffectiveTemplates([], [])).toEqual([]);
  });
});

describe("renderIssueTemplateModel (Copiar modelo)", () => {
  it("uma seção ## por campo, na ordem, separadas por linha em branco", () => {
    expect(
      renderIssueTemplateModel([
        field("passos", "Passos para reproduzir"),
        field("criterios", "Critérios de aceite"),
      ]),
    ).toBe("## Passos para reproduzir\n\n## Critérios de aceite\n");
  });

  it("ajuda e exemplo como comentário, só quando preenchidos", () => {
    expect(
      renderIssueTemplateModel([
        field("passos", "Passos para reproduzir", {
          help: "Descreva o caminho até o erro.",
          example: "1. Abrir o extrato. 2. Filtrar por data.",
        }),
        field("ambiente", "Ambiente", { help: "Produção ou homologação." }),
        field("criterios", "Critérios de aceite", { example: "Dado, quando, então." }),
        field("notas", "Notas", { help: "  ", example: "" }),
      ]),
    ).toBe(
      [
        "## Passos para reproduzir",
        "<!-- Descreva o caminho até o erro. -->",
        "<!-- Exemplo: 1. Abrir o extrato. 2. Filtrar por data. -->",
        "",
        "## Ambiente",
        "<!-- Produção ou homologação. -->",
        "",
        "## Critérios de aceite",
        "<!-- Exemplo: Dado, quando, então. -->",
        "",
        "## Notas",
        "",
      ].join("\n"),
    );
  });

  it("um --> no texto não fecha o comentário antes da hora", () => {
    const model = renderIssueTemplateModel([
      field("fluxo", "Fluxo", { help: "Tela A --> Tela B", example: "x-->y" }),
    ]);
    expect(model).toBe("## Fluxo\n<!-- Tela A -- > Tela B -->\n<!-- Exemplo: x-- >y -->\n");
  });

  it("ajuda com várias linhas fica num só comentário", () => {
    const model = renderIssueTemplateModel([
      field("passos", "Passos", { help: "Linha 1\nLinha 2" }),
    ]);
    expect(model).toBe("## Passos\n<!-- Linha 1\nLinha 2 -->\n");
  });

  it("sem campos, texto vazio", () => {
    expect(renderIssueTemplateModel([])).toBe("");
  });
});

describe("payload dos eventos (sem o texto digitado)", () => {
  it("company_profile.updated lista só os nomes dos campos que mudaram", () => {
    const before = {
      companyDescription: null,
      domainGlossary: [],
      definitionOfReady: [{ criterion: "Tem critérios de aceite" }],
      definitionOfDone: [],
      prStandard: "Título no imperativo",
    };
    const after = {
      ...before,
      domainGlossary: [{ term: "Repasse", definition: "Transferência ao lojista" }],
      definitionOfDone: [{ criterion: "Documentação atualizada" }],
    };
    expect(companyProfileChanges(before, after)).toEqual(["domainGlossary", "definitionOfDone"]);
    expect(companyProfileChanges(before, before)).toEqual([]);
    expect(JSON.stringify(companyProfileChanges(before, after))).not.toContain("Repasse");
  });

  it("project_profile.updated lista só os nomes dos campos que mudaram", () => {
    const empty = {
      stack: null,
      testCommand: null,
      lintCommand: null,
      typecheckCommand: null,
      buildCommand: null,
      branchConvention: null,
      commitConvention: null,
      prConvention: null,
    };
    expect(
      projectProfileChanges(empty, {
        ...empty,
        stack: "Node 20 + NestJS",
        testCommand: "pnpm test",
      }),
    ).toEqual(["stack", "testCommand"]);
  });

  it("issue_template.*: tipo, escopo, versão e contagem dos campos", () => {
    const payload = issueTemplateEventPayload({
      id: "t1",
      issueType: "bug",
      projectId: null,
      version: 2,
      fields: [
        field("passos", "Passos para reproduzir"),
        field("ambiente", "Ambiente", { required: false }),
      ],
    });
    expect(payload).toEqual({
      templateId: "t1",
      issueType: "bug",
      scope: "tenant",
      version: 2,
      fieldCount: 2,
      requiredCount: 1,
    });
    expect(
      issueTemplateEventPayload({
        id: "t2",
        issueType: "bug",
        projectId: "p1",
        version: 1,
        fields: [],
      }).scope,
    ).toBe("project");
  });
});

describe("perfil efetivo do repositório (adendo de 2026-12-06)", () => {
  const project = {
    stack: "Go 1.23",
    testCommand: "go test ./...",
    lintCommand: "golangci-lint run",
    typecheckCommand: null,
    buildCommand: "go build ./...",
    branchConvention: "feat/{issueKey}-{slug}",
    commitConvention: "Conventional Commits",
    prConvention: null,
  };

  it("sem perfil próprio vale a parte técnica do projeto, com source project", () => {
    expect(resolveRepositoryProfile(project, null)).toEqual({
      stack: "Go 1.23",
      testCommand: "go test ./...",
      lintCommand: "golangci-lint run",
      typecheckCommand: null,
      buildCommand: "go build ./...",
      source: "project",
    });
  });

  it("com perfil próprio vale ele por inteiro: campo nulo não herda do projeto", () => {
    const own = {
      stack: "Next.js",
      testCommand: "pnpm test",
      lintCommand: null,
      typecheckCommand: "pnpm typecheck",
      buildCommand: null,
    };
    expect(resolveRepositoryProfile(project, own)).toEqual({ ...own, source: "repository" });
  });

  it("sem perfil do projeto e sem perfil próprio, tudo nulo", () => {
    expect(resolveRepositoryProfile(null, null)).toEqual({
      stack: null,
      testCommand: null,
      lintCommand: null,
      typecheckCommand: null,
      buildCommand: null,
      source: "project",
    });
  });

  it("repositoryProfileChanges lista só os nomes dos campos que mudaram", () => {
    const before = {
      stack: null,
      testCommand: null,
      lintCommand: null,
      typecheckCommand: null,
      buildCommand: null,
    };
    expect(
      repositoryProfileChanges(before, { ...before, stack: "Next.js", testCommand: "pnpm test" }),
    ).toEqual(["stack", "testCommand"]);
  });
});
