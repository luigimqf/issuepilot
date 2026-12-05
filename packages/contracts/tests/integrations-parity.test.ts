import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (rotas da feature 002).

const pairs: ParityPair[] = [
  ["#/components/schemas/IssueState", contracts.issueStateSchema, "output"],
  ["#/components/schemas/IntegrationKind", contracts.integrationKindSchema, "output"],
  ["#/components/schemas/IntegrationProvider", contracts.integrationProviderSchema, "output"],
  ["#/components/schemas/Integration", contracts.integrationSchema, "output"],
  ["#/components/schemas/StatusMapping", contracts.statusMappingSchema, "output"],
  [ok("/integrations", "get"), contracts.integrationListSchema, "output"],
  [ok("/integrations/{provider}/oauth/start", "post"), contracts.oauthStartResponseSchema, "output"],
  [ok("/integrations/{integrationId}/test", "post"), contracts.integrationSchema, "output"],
  [ok("/integrations/issue-tracker/statuses", "get"), contracts.issueTrackerStatusListSchema, "output"],
  [ok("/status-mappings", "get"), contracts.statusMappingListSchema, "output"],
  [body("/status-mappings", "put"), contracts.statusMappingsPutSchema, "input"],
  [ok("/status-mappings", "put"), contracts.statusMappingListSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (feature 002)", () => {
  it.each(pairs)("%s", expectParity);
});

describe("parâmetros do callback e da listagem de status", () => {
  it("callback aceita só os parâmetros do contrato", () => {
    const parsed = contracts.oauthCallbackQuerySchema.parse({
      state: "s",
      installation_id: "1",
      setup_action: "install",
      code: "c",
      error: "access_denied",
    });
    expect(parsed.setup_action).toBe("install");
    expect(contracts.oauthCallbackQuerySchema.safeParse({ code: "c" }).success).toBe(false);
    expect(contracts.oauthCallbackQuerySchema.safeParse({ state: "s", setup_action: "outro" }).success).toBe(false);
  });

  it("projectKey é opcional", () => {
    expect(contracts.issueTrackerStatusesQuerySchema.parse({})).toEqual({});
  });
});

describe("mensagens da spec (002)", () => {
  const put = (mappings: unknown[]) => contracts.statusMappingsPutInputSchema.safeParse({ mappings });

  it("estado sem status e sem label", () => {
    const result = put([{ state: "quality_check", externalStatus: null, labels: [] }]);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Escolha um status ou informe ao menos uma label.");
  });

  it("label só com espaços não conta", () => {
    expect(put([{ state: "quality_check", labels: ["  "] }]).success).toBe(false);
  });

  const projectId = "0193a0a0-0000-7000-8000-000000000001";
  const putProject = (mappings: unknown[]) =>
    contracts.statusMappingsPutInputSchema.safeParse({ projectId, mappings });
  const allStates = () =>
    contracts.ISSUE_STATES.map((state) => ({ state, labels: [`ip:${state}`] }));

  it("status ou label bastam", () => {
    expect(putProject([{ state: "spec_review", externalStatus: "10001", labels: [] }]).success).toBe(
      true,
    );
    expect(putProject([{ state: "spec_review", labels: ["ip:spec-review"] }]).success).toBe(true);
  });

  it("padrão do tenant precisa dos 12 estados; projeto só os que sobrepõe", () => {
    expect(put(allStates()).success).toBe(true);
    for (const partial of [[], allStates().slice(1)]) {
      const result = put(partial);
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((i) => i.message)).toContain(
        "O mapeamento padrão precisa ter os 12 estados.",
      );
    }
    expect(putProject([]).success).toBe(true);
  });

  it("no máximo 20 labels por estado e 12 itens", () => {
    const labels = Array.from({ length: 21 }, (_, i) => `l${i}`);
    const result = putProject([{ state: "ready", labels }]);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("No máximo 20 labels por estado.");
    expect(put([...allStates(), { state: "ready", labels: ["x"] }]).success).toBe(false);
  });

  it("estado repetido é recusado", () => {
    const result = put([
      { state: "ready", labels: ["a"] },
      { state: "ready", labels: ["b"] },
    ]);
    expect(result.success).toBe(false);
  });
});
