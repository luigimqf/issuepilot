import { describe, expect, it } from "vitest";
import {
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
