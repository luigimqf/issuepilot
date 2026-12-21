// Opções da tela Auditoria (feature 015): query → filtros, dias de São Paulo → UTC, busca do tipo de evento e
// os textos do mockup aprovado × as tabelas da spec.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AUDIT_EVENT_TYPES, RULE_SEVERITY_LABELS } from "@issue-pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  AUDIT_TEXTS,
  auditHref,
  CHECKPOINT_LABELS,
  citedRuleText,
  DEFAULT_FILTERS,
  EVENT_TYPE_OPTIONS,
  eventCount,
  eventsApiQuery,
  FEEDBACK_OUTCOME_LABELS,
  filterOptions,
  GATE_RESULT_LABELS,
  isDefaultFilter,
  MAX_PAGE,
  orderText,
  orderToggle,
  OVERRIDE_STATUS_LABELS,
  pageText,
  parseFilters,
  PAYLOAD_FIELD_LABELS,
  payloadEntries,
  personLabel,
  SCOPE_CHANGE_STATUS_LABELS,
  selectedOptionIndex,
  stateChangeText,
  totalPages,
  versionedTitle,
} from "../app/(console)/auditoria/audit-options";
import { formatDateTimeSeconds } from "../lib/dates";

const PROJECT = "0193a1b2-0000-7000-8000-000000000001";
const USER = "0193a1b2-0000-7000-8000-0000000000aa";

describe("Auditoria: query → filtros", () => {
  it("sem query, o padrão; com tudo, cada filtro", () => {
    expect(parseFilters({})).toEqual(DEFAULT_FILTERS);
    expect(
      parseFilters({
        tarefa: " PAG-42 ",
        projeto: PROJECT,
        ator: "spec-writer",
        tipo: "override.decided",
        de: "2026-12-01",
        ate: "2026-12-20",
        ordem: "asc",
        pagina: "3",
        evento: "42",
      }),
    ).toEqual({
      issueKey: "PAG-42",
      projectId: PROJECT,
      actor: "spec-writer",
      eventType: "override.decided",
      from: "2026-12-01",
      to: "2026-12-20",
      order: "asc",
      page: 3,
      eventId: "42",
    });
    expect(parseFilters({ ator: USER }).actor).toBe(USER);
  });

  it("valor desconhecido cai no padrão", () => {
    expect(
      parseFilters({
        tarefa: "   ",
        projeto: "pagamentos",
        ator: "alguém",
        tipo: "issue.deleted",
        de: "ontem",
        ate: "2026-02-31",
        ordem: "crescente",
        pagina: "-1",
        evento: "abc",
      }),
    ).toEqual(DEFAULT_FILTERS);
    expect(parseFilters({ tipo: ["override.decided", "gate.recorded"] }).eventType).toBeNull();
  });

  it("a chave da tarefa é lida em maiúsculas; a página tem teto", () => {
    expect(parseFilters({ tarefa: " pag-42 " }).issueKey).toBe("PAG-42");
    expect(parseFilters({ pagina: "99999999999999999999" }).page).toBe(MAX_PAGE);
    expect(parseFilters({ pagina: String(MAX_PAGE + 1) }).page).toBe(MAX_PAGE);
    expect(parseFilters({ pagina: "7" }).page).toBe(7);
  });

  it("período invertido é lido na ordem certa", () => {
    expect(parseFilters({ de: "2026-12-20", ate: "2026-12-01" })).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-20",
    });
  });

  it("o endereço só leva o que sai do padrão", () => {
    expect(auditHref(DEFAULT_FILTERS)).toBe("/auditoria");
    const filters = { ...DEFAULT_FILTERS, issueKey: "PAG-42", eventType: "gate.recorded" as const };
    expect(auditHref({ ...filters, page: 2 })).toBe(
      "/auditoria?tarefa=PAG-42&tipo=gate.recorded&pagina=2",
    );
    expect(auditHref({ ...filters, eventId: "7" })).toBe(
      "/auditoria?tarefa=PAG-42&tipo=gate.recorded&evento=7",
    );
    expect(isDefaultFilter({ ...DEFAULT_FILTERS, page: 4, eventId: "7" })).toBe(true);
    expect(isDefaultFilter(filters)).toBe(false);
    expect(auditHref({ ...filters, order: "desc", page: 2 })).toBe(
      "/auditoria?tarefa=PAG-42&tipo=gate.recorded&ordem=desc&pagina=2",
    );
  });

  it("o controle de ordem mostra a ordem em uso e leva à contrária, na primeira página", () => {
    const T = AUDIT_TEXTS.order;
    // Sem tarefa o padrão é o mais novo primeiro; com tarefa, o mais antigo.
    expect(orderToggle({ ...DEFAULT_FILTERS, page: 3, eventId: "7" })).toEqual({
      label: T.desc,
      href: "/auditoria?ordem=asc",
    });
    expect(orderToggle({ ...DEFAULT_FILTERS, order: "asc" })).toEqual({
      label: T.asc,
      href: "/auditoria",
    });
    expect(orderToggle({ ...DEFAULT_FILTERS, issueKey: "PAG-42" })).toEqual({
      label: T.asc,
      href: "/auditoria?tarefa=PAG-42&ordem=desc",
    });
    expect(orderToggle({ ...DEFAULT_FILTERS, issueKey: "PAG-42", order: "desc" })).toEqual({
      label: T.desc,
      href: "/auditoria?tarefa=PAG-42",
    });
  });
});

describe("Auditoria: query da API", () => {
  const query = (filters: Parameters<typeof eventsApiQuery>[0]) =>
    Object.fromEntries(new URLSearchParams(eventsApiQuery(filters)));

  it("página e tamanho sempre; filtro só quando escolhido", () => {
    expect(query(DEFAULT_FILTERS)).toEqual({ page: "1", pageSize: "20" });
    expect(
      query({
        ...DEFAULT_FILTERS,
        issueKey: "PAG-42",
        projectId: PROJECT,
        actor: USER,
        eventType: "override.decided",
        page: 2,
      }),
    ).toEqual({
      page: "2",
      pageSize: "20",
      issueKey: "PAG-42",
      projectId: PROJECT,
      actorId: USER,
      eventType: "override.decided",
    });
    expect(query({ ...DEFAULT_FILTERS, order: "asc" })).toEqual({
      page: "1",
      pageSize: "20",
      order: "asc",
    });
  });

  it("o dia de São Paulo vira o intervalo em UTC, com o último dia inteiro", () => {
    const sent = query({ ...DEFAULT_FILTERS, from: "2026-12-01", to: "2026-12-20" });
    expect(sent.from).toBe("2026-12-01T03:00:00.000Z");
    // "Até 20/12" inclui o dia 20 inteiro: a API recebe o começo do dia 21.
    expect(sent.to).toBe("2026-12-21T03:00:00.000Z");
    expect(query({ ...DEFAULT_FILTERS, from: "2026-12-31", to: "2026-12-31" })).toMatchObject({
      from: "2026-12-31T03:00:00.000Z",
      to: "2027-01-01T03:00:00.000Z",
    });
  });
});

describe("Auditoria: filtro Tipo de evento", () => {
  it("tem os 68 tipos, pelo rótulo, em ordem alfabética", () => {
    expect(EVENT_TYPE_OPTIONS).toHaveLength(AUDIT_EVENT_TYPES.length);
    expect(new Set(EVENT_TYPE_OPTIONS.map((option) => option.value))).toEqual(
      new Set(AUDIT_EVENT_TYPES),
    );
    const labels = EVENT_TYPE_OPTIONS.map((option) => option.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, "pt-BR")));
  });

  it("a lista abre com a opção escolhida marcada (Enter em seguida mantém a escolha)", () => {
    const all = [{ value: "", label: "Todos" }, ...EVENT_TYPE_OPTIONS];
    const index = selectedOptionIndex(all, "role.assigned");
    expect(all[index]!.value).toBe("role.assigned");
    expect(selectedOptionIndex(all, null)).toBe(0);
    // Opção fora da lista (busca que não a contém): a primeira.
    expect(selectedOptionIndex(filterOptions(EVENT_TYPE_OPTIONS, "convite"), "role.assigned")).toBe(
      0,
    );
  });

  it("a busca ignora maiúsculas e acentos e casa em qualquer parte do rótulo", () => {
    const labels = (text: string) =>
      filterOptions(EVENT_TYPE_OPTIONS, text).map((option) => option.label);
    expect(labels("overr")).toEqual(["Override decidido", "Override pedido"]);
    expect(labels("REVISAO")).toEqual(["PR pronto para revisão", "Revisão do PR recebida"]);
    expect(labels("  jira ")).toContain("Status sincronizado com o Jira");
    expect(labels("")).toHaveLength(AUDIT_EVENT_TYPES.length);
    expect(labels("xyz")).toEqual([]);
  });
});

describe("Auditoria: textos da lista e do detalhe", () => {
  it("contagem, ordem e paginação", () => {
    expect(eventCount(1)).toBe("1 evento");
    expect(eventCount(214)).toBe("214 eventos");
    expect(orderText(DEFAULT_FILTERS)).toBe("Do mais novo para o mais antigo");
    expect(orderText({ issueKey: "PAG-42", order: null })).toBe(
      "Linha do tempo de PAG-42: do mais antigo para o mais novo",
    );
    expect(personLabel({ name: "Ana Souza", active: true })).toBe("Ana Souza");
    expect(personLabel({ name: "Ana Souza", active: false })).toBe("Ana Souza (desativado)");
    expect(totalPages(0)).toBe(1);
    expect(totalPages(20)).toBe(1);
    expect(totalPages(214)).toBe(11);
    expect(pageText(1, 214)).toBe("Página 1 de 11");
  });

  it("regra citada: a primeira com a versão e quantas mais", () => {
    const rule = (title: string, version: number) => ({
      ruleId: PROJECT,
      ruleVersionId: PROJECT,
      title,
      version,
    });
    expect(citedRuleText([])).toBeNull();
    expect(citedRuleText([rule("Sem CPF em log", 3)])).toEqual({
      first: "Sem CPF em log (v3)",
      more: 0,
    });
    expect(citedRuleText([rule("A", 1), rule("B", 2), rule("C", 1)])).toEqual({
      first: "A (v1)",
      more: 2,
    });
  });

  it("título com versão; sem versão conhecida, só o título", () => {
    expect(versionedTitle("Sem PII em logs", 3)).toBe("Sem PII em logs (v3)");
    expect(versionedTitle("Sem PII em logs", null)).toBe("Sem PII em logs");
    expect(versionedTitle(null, null)).toBe("—");
  });

  it("estado alterado: os dois estados; sem os dois, nada", () => {
    expect(stateChangeText({ fromState: "quality_check", toState: "impl_review" })).toBe(
      "quality_check → impl_review",
    );
    expect(stateChangeText({ fromState: null, toState: "ready" })).toBe("ready");
    expect(stateChangeText({ fromState: null, toState: null })).toBeNull();
  });

  it("data e hora de São Paulo, com segundos", () => {
    expect(formatDateTimeSeconds("2026-12-14T13:32:27.000Z")).toBe("14/12/2026, 10:32:27");
  });

  it("dados do evento: nome em português, pessoa pelo nome, o resto com o nome técnico", () => {
    const entries = payloadEntries(
      {
        decision: "approved",
        decidedBy: USER,
        requestedBy: "0193a1b2-0000-7000-8000-0000000000bb",
        hasNote: true,
        labels: ["ip:spec", "issue-pilot"],
        findings: { critical: 0, major: 1 },
        note: null,
        nested: { a: { b: 1 } },
      },
      [{ id: USER, name: "Tiago Lima" }],
    );
    expect(entries).toEqual([
      { name: "Decisão", technical: false, value: "approved" },
      { name: "Decidido por", technical: false, value: "Tiago Lima" },
      // Pessoa que não veio em `people` (não é mais do tenant): fica o id.
      { name: "Pedido por", technical: false, value: "0193a1b2-0000-7000-8000-0000000000bb" },
      { name: "hasNote", technical: true, value: "true" },
      { name: "Labels", technical: false, value: "ip:spec, issue-pilot" },
      { name: "findings", technical: true, value: "critical: 0 · major: 1" },
      { name: "note", technical: true, value: "—" },
      { name: "nested", technical: true, value: '{"a":{"b":1}}' },
    ]);
    expect(payloadEntries({}, [])).toEqual([]);
  });
});

describe("Auditoria: textos × tabelas da spec 015", () => {
  const SPEC = readFileSync(
    resolve(import.meta.dirname, "../../../specs/features/015-console-auditoria/spec.md"),
    "utf8",
  );
  const section = SPEC.slice(
    SPEC.indexOf("### Textos da tela"),
    SPEC.indexOf("### Rótulos dos eventos"),
  );
  const rows = section
    .split(/\r?\n/)
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .filter((cells) => cells.length > 3);
  const specText = (where: string) => {
    const found = rows.filter((cells) => cells[1] === where);
    expect(found.length, where).toBe(1);
    return found[0]![2]!;
  };
  const T = AUDIT_TEXTS;

  it("lista", () => {
    expect(T.help).toBe(specText("Subtítulo"));
    expect(T.filters).toBe(specText("Formulário dos filtros — nome"));
    expect(T.all).toBe(specText("Filtro sem escolha"));
    expect(T.people).toBe(specText("Filtro de pessoa — grupo de pessoas"));
    expect(T.agents).toBe(specText("Filtro de pessoa — grupo de agentes"));
    expect(T.noType).toBe(specText("Tipo de evento — nenhuma opção"));
    expect(T.from).toBe(specText("Período — início"));
    expect(T.to).toBe(specText("Período — fim"));
    expect(T.filter).toBe(specText("Botão do filtro"));
    expect(T.clear).toBe(specText("Link para tirar os filtros"));
    expect(eventCount(1)).toBe(specText("Contagem — um"));
    expect(eventCount(7)).toBe(specText("Contagem — vários").replace("{n}", "7"));
    expect(personLabel({ name: "Ana", active: false })).toBe(
      specText("Filtro de pessoa — pessoa desativada").replace("{nome}", "Ana"),
    );
    expect(T.order.label).toBe(specText("Ordem — rótulo"));
    expect(T.order.desc).toBe(specText("Ordem — mais novo primeiro"));
    expect(T.order.asc).toBe(specText("Ordem — mais antigo primeiro"));
    expect(T.order.toggle).toBe(specText("Ordem — dica do botão"));
    const order = (issueKey: string | null, value: "asc" | "desc") =>
      orderText({ issueKey, order: value });
    expect(order(null, "desc")).toBe(specText("Ordem sem tarefa — mais novo primeiro"));
    expect(order(null, "asc")).toBe(specText("Ordem sem tarefa — mais antigo primeiro"));
    expect(order("PAG-42", "asc")).toBe(
      specText("Ordem com tarefa — mais antigo primeiro").replace("{tarefa}", "PAG-42"),
    );
    expect(order("PAG-42", "desc")).toBe(
      specText("Ordem com tarefa — mais novo primeiro").replace("{tarefa}", "PAG-42"),
    );
    expect(T.details).toBe(specText("Coluna do link"));
    expect(T.open).toBe(specText("Link da linha"));
    expect(T.openEvent("Estado alterado", "21/12/2026, 10:00:00")).toBe(
      specText("Link da linha — nome para leitor de tela")
        .replace("{evento}", "Estado alterado")
        .replace("{data}", "21/12/2026, 10:00:00"),
    );
    expect(T.filterByIssue("PAG-42")).toBe(
      specText("Chave da tarefa na linha — dica").replace("{tarefa}", "PAG-42"),
    );
    expect(T.pagination).toBe(specText("Paginação — nome da navegação"));
    expect(pageText(2, 45)).toBe(
      specText("Paginação").replace("{pagina}", "2").replace("{total}", "3"),
    );
    expect(T.previous).toBe(specText("Página anterior"));
    expect(T.next).toBe(specText("Próxima página"));
  });

  it("detalhe", () => {
    const D = T.detail;
    expect(D.title).toBe(specText("Detalhe — título"));
    expect(D.close).toBe(specText("Detalhe — fechar"));
    expect(D.openIssue).toBe(specText("Detalhe — link da tarefa"));
    expect(D.openReview).toBe(specText("Detalhe — link da revisão"));
    expect(Object.values(D.event).join(" · ")).toBe(specText("Detalhe — campos do evento"));
    expect(D.feedbackTitle).toBe(specText("Detalhe — bloco do feedback"));
    expect(Object.values(D.feedback).join(" · ")).toBe(specText("Detalhe — campos do feedback"));
    expect(D.conflictsTitle).toBe(specText("Detalhe — bloco dos conflitos"));
    expect(D.overrideTitle).toBe(specText("Detalhe — bloco do override"));
    expect(Object.values(D.override).join(" · ")).toBe(specText("Detalhe — campos do override"));
    expect(D.scopeChangeTitle).toBe(specText("Detalhe — bloco da mudança de escopo"));
    expect(Object.values(D.scopeChange).join(" · ")).toBe(
      specText("Detalhe — campos da mudança de escopo"),
    );
    expect(D.gateTitle).toBe(specText("Detalhe — bloco do gate"));
    expect(Object.values(D.gate).join(" · ")).toBe(specText("Detalhe — campos do gate"));
    expect(D.cycleAndIteration(1, 2)).toBe(
      specText("Detalhe — ciclo e iteração").replace("{ciclo}", "1").replace("{iteracao}", "2"),
    );
    expect(D.decidedAt("Ana", "21/12/2026, 10:00:00")).toBe(
      specText("Detalhe — quem decidiu e quando")
        .replace("{nome}", "Ana")
        .replace("{data}", "21/12/2026, 10:00:00"),
    );
    expect(D.rulesTitle).toBe(specText("Detalhe — bloco das regras"));
    expect(D.ruleText).toBe(specText("Detalhe — texto da regra"));
    expect(D.payloadTitle).toBe(specText("Detalhe — bloco do payload"));
    expect(D.loadFailed).toBe(specText("Detalhe — falha ao carregar"));
  });

  it("rótulos de checkpoint, resultado e situação", () => {
    expect(Object.values(CHECKPOINT_LABELS).join(" · ")).toBe(specText("Checkpoints"));
    expect(Object.values(FEEDBACK_OUTCOME_LABELS).join(" · ")).toBe(
      specText("Resultado do feedback"),
    );
    expect(Object.values(OVERRIDE_STATUS_LABELS).join(" · ")).toBe(
      specText("Situação do override"),
    );
    expect(Object.values(SCOPE_CHANGE_STATUS_LABELS).join(" · ")).toBe(
      specText("Situação da mudança de escopo"),
    );
    expect(Object.values(GATE_RESULT_LABELS).join(" · ")).toBe(specText("Resultado do gate"));
    expect(RULE_SEVERITY_LABELS.blocker).toBe("Bloqueante");
  });

  it("nomes dos campos do payload", () => {
    const table = rows.filter((cells) => cells[1]!.startsWith("`"));
    const fromSpec = Object.fromEntries(
      table.flatMap((cells) =>
        cells[1]!.split(",").map((key) => [key.trim().slice(1, -1), cells[2]!] as const),
      ),
    );
    expect(PAYLOAD_FIELD_LABELS).toEqual(fromSpec);
  });
});
