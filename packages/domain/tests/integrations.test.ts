import { describe, expect, it } from "vitest";
import {
  chooseIssueTrackerSite,
  ISSUE_STATES,
  issueStateDisplayName,
  missingScopes,
  normalizeLabels,
  resolveEffectiveMapping,
  statusAfterConnect,
  validateStatusMappings,
  type StatusMappingEntry,
} from "../src/index.js";

const entry = (
  overrides: Partial<StatusMappingEntry> & Pick<StatusMappingEntry, "state">,
): StatusMappingEntry => ({
  externalStatus: null,
  externalStatusName: null,
  labels: [],
  ...overrides,
});

describe("estados", () => {
  it("12 estados, exibidos como 'nome pt-BR (técnico)'", () => {
    expect(ISSUE_STATES).toHaveLength(12);
    expect(issueStateDisplayName("spec_review")).toBe("Revisão do plano (spec_review)");
    expect(issueStateDisplayName("needs_info")).toBe("Aguardando PO (needs_info)");
    expect(issueStateDisplayName("in_code_review")).toBe("Em code review (in_code_review)");
  });
});

describe("resolveEffectiveMapping", () => {
  const defaults = ISSUE_STATES.map((state) => entry({ state, labels: [`ip:${state}`] }));

  it("sem projeto, todo estado vem do tenant", () => {
    const effective = resolveEffectiveMapping(defaults);
    expect(effective).toHaveLength(12);
    expect(effective.every((m) => m.source === "tenant")).toBe(true);
  });

  it("projeto sobrepõe só os estados que define (cenário da spec)", () => {
    const tenant = [
      entry({ state: "spec_review", externalStatus: "10001", externalStatusName: "Em análise" }),
    ];
    const project = [
      entry({
        state: "spec_review",
        externalStatus: "10002",
        externalStatusName: "Revisão técnica",
      }),
    ];
    const [spec] = resolveEffectiveMapping(
      [...defaults.filter((d) => d.state !== "spec_review"), ...tenant],
      project,
    ).filter((m) => m.state === "spec_review");
    expect(spec).toMatchObject({ externalStatusName: "Revisão técnica", source: "project" });
  });

  it("mantém a ordem dos estados da pipeline", () => {
    const effective = resolveEffectiveMapping([...defaults].reverse());
    expect(effective.map((m) => m.state)).toEqual([...ISSUE_STATES]);
  });
});

describe("validateStatusMappings", () => {
  it("estado sem status e sem label", () => {
    expect(validateStatusMappings([entry({ state: "quality_check" })], "project")).toEqual([
      { index: 0, problem: "missing_status_and_label" },
    ]);
  });

  it("status sozinho ou label sozinha bastam", () => {
    expect(
      validateStatusMappings([entry({ state: "ready", externalStatus: "1" })], "project"),
    ).toEqual([]);
    expect(
      validateStatusMappings([entry({ state: "ready", labels: ["ip:ready"] })], "project"),
    ).toEqual([]);
  });

  it("label com espaço ou longa demais é inválida", () => {
    expect(
      validateStatusMappings([entry({ state: "ready", labels: ["em analise"] })], "project"),
    ).toEqual([{ index: 0, problem: "invalid_label" }]);
    expect(
      validateStatusMappings([entry({ state: "ready", labels: ["x".repeat(101)] })], "project")[0]
        ?.problem,
    ).toBe("invalid_label");
  });

  it("estado repetido no mesmo escopo", () => {
    const issues = validateStatusMappings(
      [entry({ state: "ready", labels: ["a"] }), entry({ state: "ready", labels: ["b"] })],
      "project",
    );
    expect(issues).toEqual([{ index: 1, problem: "duplicate_state" }]);
  });

  it("mais de 20 labels num estado", () => {
    const labels = Array.from({ length: 21 }, (_, i) => `l${i}`);
    expect(validateStatusMappings([entry({ state: "ready", labels })], "project")).toEqual([
      { index: 0, problem: "too_many_labels" },
    ]);
    expect(
      validateStatusMappings([entry({ state: "ready", labels: labels.slice(0, 20) })], "project"),
    ).toEqual([]);
  });

  it("padrão do tenant precisa dos 12 estados; projeto guarda só os que sobrepõe", () => {
    const all = ISSUE_STATES.map((state) => entry({ state, labels: [`ip:${state}`] }));
    expect(validateStatusMappings(all, "tenant")).toEqual([]);
    expect(validateStatusMappings(all.slice(1), "tenant")).toEqual([
      { index: null, problem: "incomplete_tenant_mapping" },
    ]);
    expect(validateStatusMappings([], "tenant")).toEqual([
      { index: null, problem: "incomplete_tenant_mapping" },
    ]);
    expect(validateStatusMappings(all.slice(0, 1), "project")).toEqual([]);
  });
});

describe("normalizeLabels", () => {
  it("apara, remove vazias e repetidas, mantendo a ordem", () => {
    expect(normalizeLabels([" ip:ready ", "", "  ", "ip:ready", "outra"])).toEqual([
      "ip:ready",
      "outra",
    ]);
  });
});

describe("conexão", () => {
  it("escopos faltando, na ordem dos exigidos", () => {
    expect(missingScopes(["a", "b", "c"], ["c", "a"])).toEqual(["b"]);
    expect(missingScopes(["a"], ["a", "extra"])).toEqual([]);
  });

  it("com escopo faltando, a integração nasce com erro", () => {
    expect(statusAfterConnect([])).toBe("connected");
    expect(statusAfterConnect(["manage:jira-webhook"])).toBe("error");
  });
});

describe("chooseIssueTrackerSite", () => {
  it("reconexão: vale o site já conectado, mesmo com vários autorizados", () => {
    expect(chooseIssueTrackerSite(["a", "b"], "b")).toEqual({ siteId: "b" });
  });

  it("um só site: ele, mesmo diferente do conectado antes", () => {
    expect(chooseIssueTrackerSite(["a"], null)).toEqual({ siteId: "a" });
    expect(chooseIssueTrackerSite(["a"], "antigo")).toEqual({ siteId: "a" });
  });

  it("vários sites e nenhum já conectado: ambíguo; nenhum site: none", () => {
    expect(chooseIssueTrackerSite(["a", "b"], null)).toEqual({ ambiguous: true });
    expect(chooseIssueTrackerSite(["a", "b"], "antigo")).toEqual({ ambiguous: true });
    expect(chooseIssueTrackerSite([], null)).toEqual({ none: true });
  });
});
