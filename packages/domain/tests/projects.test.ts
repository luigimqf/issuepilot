import { describe, expect, it } from "vitest";
import {
  checkClaudeMd,
  claudeMdCheckChanged,
  CLAUDE_MD_REQUIRED_SECTIONS,
  formatMissingSections,
  planProjectUpdate,
  projectsVisibleTo,
  type EffectivePermission,
} from "../src/index.js";

const VALID = [
  "# Projeto Pagamentos",
  "",
  "## Arquitetura e pastas",
  "apps/ e packages/",
  "## Padrões de código e nomenclatura",
  "## Bibliotecas aprovadas e proibidas",
  "## Como rodar testes, lint e build",
  "## Convenções de branch, commit e PR",
  "## Exemplos de referência",
  "Veja src/payments.",
].join("\n");

const without = (section: string) =>
  VALID.split("\n")
    .filter((line) => line !== `## ${section}`)
    .join("\n");

describe("CLAUDE.md (D11)", () => {
  it("as 6 seções obrigatórias, na ordem do template", () => {
    expect(CLAUDE_MD_REQUIRED_SECTIONS).toEqual([
      "Arquitetura e pastas",
      "Padrões de código e nomenclatura",
      "Bibliotecas aprovadas e proibidas",
      "Como rodar testes, lint e build",
      "Convenções de branch, commit e PR",
      "Exemplos de referência",
    ]);
  });

  it("válido com as 6 seções; basta o título existir", () => {
    expect(checkClaudeMd(VALID)).toEqual({ status: "valid", missingSections: [] });
  });

  it("arquivo ausente → missing, sem seções", () => {
    expect(checkClaudeMd(null)).toEqual({ status: "missing", missingSections: [] });
  });

  it("arquivo vazio → invalid com as 6 seções", () => {
    expect(checkClaudeMd("")).toEqual({
      status: "invalid",
      missingSections: [...CLAUDE_MD_REQUIRED_SECTIONS],
    });
  });

  it("sem uma seção ou várias, na ordem do template", () => {
    expect(checkClaudeMd(without("Exemplos de referência"))).toEqual({
      status: "invalid",
      missingSections: ["Exemplos de referência"],
    });
    const several = without("Exemplos de referência").replace("## Arquitetura e pastas\n", "");
    expect(checkClaudeMd(several).missingSections).toEqual([
      "Arquitetura e pastas",
      "Exemplos de referência",
    ]);
  });

  it("título com outra caixa conta; espaços e # finais são ignorados", () => {
    const content = VALID.replace("## Exemplos de referência", "##   EXEMPLOS DE REFERÊNCIA  ##  ");
    expect(checkClaudeMd(content).status).toBe("valid");
  });

  it("só nível ##: # e ### não contam", () => {
    expect(
      checkClaudeMd(VALID.replace("## Exemplos de referência", "# Exemplos de referência"))
        .missingSections,
    ).toEqual(["Exemplos de referência"]);
    expect(
      checkClaudeMd(VALID.replace("## Exemplos de referência", "### Exemplos de referência"))
        .missingSections,
    ).toEqual(["Exemplos de referência"]);
  });

  it("título dentro de bloco de código cercado não conta", () => {
    const content = `${without("Exemplos de referência")}\n\`\`\`md\n## Exemplos de referência\n\`\`\`\n`;
    expect(checkClaudeMd(content).missingSections).toEqual(["Exemplos de referência"]);
    const tilde = `${without("Exemplos de referência")}\n~~~\n## Exemplos de referência\n~~~\n`;
    expect(checkClaudeMd(tilde).missingSections).toEqual(["Exemplos de referência"]);
  });

  it("aceita CRLF", () => {
    expect(checkClaudeMd(VALID.replaceAll("\n", "\r\n")).status).toBe("valid");
  });

  it("seções faltando separadas por vírgula (os nomes contêm ' e ')", () => {
    expect(formatMissingSections(["Exemplos de referência"])).toBe("Exemplos de referência");
    expect(formatMissingSections(["Arquitetura e pastas", "Exemplos de referência"])).toBe(
      "Arquitetura e pastas, Exemplos de referência",
    );
  });

  it("checagem mudou quando o status ou as seções mudam", () => {
    const missing = { status: "missing" as const, missingSections: [] };
    const web = { status: "invalid" as const, missingSections: ["Exemplos de referência"] };
    expect(claudeMdCheckChanged(missing, missing)).toBe(false);
    expect(claudeMdCheckChanged({ status: "unknown", missingSections: [] }, missing)).toBe(true);
    expect(claudeMdCheckChanged(missing, web)).toBe(true);
    expect(
      claudeMdCheckChanged(web, { status: "invalid", missingSections: ["Arquitetura e pastas"] }),
    ).toBe(true);
    expect(claudeMdCheckChanged(web, { ...web, missingSections: [...web.missingSections] })).toBe(
      false,
    );
  });
});

describe("projetos visíveis", () => {
  const p = (permission: EffectivePermission["permission"], projectId: string | null) => ({
    permission,
    projectId,
  });

  it("alguma permissão no tenant inteiro → todos (null)", () => {
    expect(projectsVisibleTo([p("audit.read", null), p("pipeline.execute", "a")])).toBeNull();
  });

  it("só atribuições por projeto → os ids, sem repetição", () => {
    expect(
      projectsVisibleTo([
        p("pipeline.execute", "b"),
        p("projects.manage", "a"),
        p("audit.read", "b"),
      ]),
    ).toEqual(["a", "b"]);
  });

  it("sem permissões → nenhum projeto", () => {
    expect(projectsVisibleTo([])).toEqual([]);
  });
});

describe("atualização de projeto", () => {
  const current = { name: "Pagamentos", issueTrackerProjectKey: "PAG", archived: false };

  it("renomear: project.updated, sem sincronizar o webhook", () => {
    expect(planProjectUpdate(current, { name: "Pagamentos BR" })).toEqual({
      changes: { name: "Pagamentos BR" },
      events: ["project.updated"],
      syncJiraWebhook: false,
    });
  });

  it("chave omitida não muda; mesmos valores não geram evento", () => {
    expect(planProjectUpdate(current, { name: "Pagamentos" })).toEqual({
      changes: {},
      events: [],
      syncJiraWebhook: false,
    });
    expect(
      planProjectUpdate(current, {
        name: "Pagamentos",
        issueTrackerProjectKey: "PAG",
        archived: false,
      }),
    ).toEqual({ changes: {}, events: [], syncJiraWebhook: false });
  });

  it("mudar ou remover a chave sincroniza o webhook", () => {
    expect(
      planProjectUpdate(current, { name: "Pagamentos", issueTrackerProjectKey: "PGT" }),
    ).toEqual({
      changes: { issueTrackerProjectKey: "PGT" },
      events: ["project.updated"],
      syncJiraWebhook: true,
    });
    expect(
      planProjectUpdate(current, { name: "Pagamentos", issueTrackerProjectKey: null }),
    ).toMatchObject({
      changes: { issueTrackerProjectKey: null },
      syncJiraWebhook: true,
    });
    expect(
      planProjectUpdate(
        { ...current, issueTrackerProjectKey: null },
        { name: "Pagamentos", issueTrackerProjectKey: "PAG" },
      ),
    ).toMatchObject({ syncJiraWebhook: true });
  });

  it("arquivar e desarquivar: eventos próprios; sincroniza só com chave", () => {
    expect(planProjectUpdate(current, { name: "Pagamentos", archived: true })).toEqual({
      changes: { archived: true },
      events: ["project.archived"],
      syncJiraWebhook: true,
    });
    expect(
      planProjectUpdate({ ...current, archived: true }, { name: "Pagamentos", archived: false }),
    ).toEqual({
      changes: { archived: false },
      events: ["project.unarchived"],
      syncJiraWebhook: true,
    });
    expect(
      planProjectUpdate(
        { ...current, issueTrackerProjectKey: null },
        { name: "Pagamentos", archived: true },
      ),
    ).toMatchObject({ events: ["project.archived"], syncJiraWebhook: false });
  });

  it("mudar a chave de um projeto arquivado não sincroniza (a chave não está no filtro)", () => {
    expect(
      planProjectUpdate(
        { ...current, archived: true },
        { name: "Pagamentos", issueTrackerProjectKey: "PGT" },
      ),
    ).toMatchObject({ syncJiraWebhook: false });
  });

  it("renomear e arquivar juntos: dois eventos", () => {
    expect(planProjectUpdate(current, { name: "Legado", archived: true }).events).toEqual([
      "project.updated",
      "project.archived",
    ]);
  });
});
