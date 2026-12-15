import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPROVAL_DECISIONS,
  APPROVAL_TEXTS,
  approvalsHref,
  approvalTabsFor,
  parseApprovalTab,
  pendingApprovalsLabel,
} from "../app/(console)/aprovacoes-pendentes/approval-options";

const projectId = "0190a000-0000-7000-8000-000000000001";

describe("Aprovações pendentes: abas e endereço", () => {
  it("cada aba só existe para quem tem a permissão dela, em qualquer escopo", () => {
    expect(approvalTabsFor([{ permission: "overrides.approve", projectId: null }])).toEqual([
      "overrides",
    ]);
    expect(approvalTabsFor([{ permission: "scope_changes.approve", projectId }])).toEqual([
      "escopo",
    ]);
    expect(
      approvalTabsFor([
        { permission: "scope_changes.approve", projectId: null },
        { permission: "overrides.approve", projectId },
      ]),
    ).toEqual(["overrides", "escopo"]);
    expect(approvalTabsFor([{ permission: "pipeline.execute", projectId: null }])).toEqual([]);
  });

  it("a aba vem da query; valor desconhecido ou aba sem permissão cai na primeira que a pessoa tem", () => {
    const both = ["overrides", "escopo"] as const;
    expect(parseApprovalTab({}, both)).toBe("overrides");
    expect(parseApprovalTab({ aba: "escopo" }, both)).toBe("escopo");
    expect(parseApprovalTab({ aba: "outra" }, both)).toBe("overrides");
    expect(parseApprovalTab({ aba: ["escopo", "overrides"] }, both)).toBe("escopo");
    expect(parseApprovalTab({ aba: "overrides" }, ["escopo"])).toBe("escopo");
    expect(parseApprovalTab({}, [])).toBeNull();
  });

  it("endereço de cada aba", () => {
    expect(approvalsHref("overrides")).toBe("/aprovacoes-pendentes");
    expect(approvalsHref("escopo")).toBe("/aprovacoes-pendentes?aba=escopo");
  });

  it("texto do selo do menu para leitores de tela", () => {
    expect(pendingApprovalsLabel(1)).toBe("1 aguardando");
    expect(pendingApprovalsLabel(3)).toBe("3 aguardando");
  });
});

describe("Aprovações pendentes: textos × tabela da spec 012", () => {
  const SPEC = resolve(
    import.meta.dirname,
    "../../../specs/features/012-feedback-conflito/spec.md",
  );
  const text = readFileSync(SPEC, "utf8");
  const section = text.slice(text.indexOf("## Textos da interface"));
  const rows = section
    .slice(0, section.indexOf("## Decisões registradas"))
    .split(/\r?\n/)
    .map((line) => line.split("|").map((cell) => cell.trim()));
  /** Texto da linha "Console — <onde>" da tabela. */
  const specText = (where: string): string => {
    const found = rows.filter(
      (cells) => cells[1] === `Console — ${where}` || cells[1]?.startsWith(`Console — ${where} (`),
    );
    expect(found.length, where).toBe(1);
    return found[0]![2]!;
  };
  const T = APPROVAL_TEXTS;
  const D = APPROVAL_DECISIONS;

  it("título, apoio das abas, listas vazias e falha ao carregar", () => {
    expect(T.title).toBe(specText("título"));
    expect(T.subtitle).toBe(specText("subtítulo"));
    expect(`${T.tabLabel.overrides(2)} · ${T.tabLabel.escopo(1)}`).toBe(
      specText("abas").replace("{n}", "2").replace("{n}", "1"),
    );
    expect(T.tabHelp.overrides).toBe(specText("apoio da aba Overrides"));
    expect(T.tabHelp.escopo).toBe(specText("apoio da aba Mudanças de escopo"));
    expect(`${T.empty.overrides.title} / ${T.empty.overrides.help}`).toBe(
      specText("sem overrides"),
    );
    expect(`${T.empty.escopo.title} / ${T.empty.escopo.help}`).toBe(specText("sem mudanças"));
    expect(T.loadFailed).toBe(specText("falha ao carregar"));
  });

  it("botões, diálogos, explicações e avisos de sucesso", () => {
    const decisions = [
      D["override.approved"],
      D["override.denied"],
      D["scope.approved"],
      D["scope.rejected"],
    ];
    expect(`${decisions[0]!.action} · ${decisions[1]!.action}`).toBe(specText("botões override"));
    expect(`${decisions[2]!.action} · ${decisions[3]!.action}`).toBe(specText("botões escopo"));
    expect([...decisions.map((item) => item.title), T.note, T.noteHelp, T.cancel].join(" · ")).toBe(
      specText("diálogos"),
    );
    expect(D["override.approved"].explanation).toBe(specText("explicação: aprovar override"));
    expect(D["override.denied"].explanation).toBe(specText("explicação: negar override"));
    expect(D["scope.approved"].explanation).toBe(specText("explicação: aprovar mudança"));
    expect(D["scope.rejected"].explanation).toBe(specText("explicação: manter escopo"));
    expect(decisions.map((item) => item.done).join(" · ")).toBe(specText("sucesso"));
  });
});
