import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (rotas da feature 007).

const pairs: ParityPair[] = [
  ["#/components/schemas/DeviceAuthorization", contracts.deviceAuthorizationSchema, "output"],
  [
    "#/components/schemas/DeviceAuthorizationPreview",
    contracts.deviceAuthorizationPreviewSchema,
    "output",
  ],
  ["#/components/schemas/CliToken", contracts.cliTokenSchema, "output"],
  ["#/components/schemas/CliTokenIssued", contracts.cliTokenIssuedSchema, "output"],
  [body("/cli/device-authorizations", "post"), contracts.deviceAuthorizationInputSchema, "input"],
  [
    body("/cli/device-authorizations/{userCode}/approve", "post"),
    contracts.deviceApprovalInputSchema,
    "input",
  ],
  ["#/components/parameters/AgentHeader/schema", contracts.agentNameSchema, "input"],
  [body("/cli/tokens", "post"), contracts.deviceCodeExchangeInputSchema, "input"],
  [ok("/cli/tokens", "get"), contracts.cliTokenListSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (feature 007)", () => {
  it.each(pairs)("%s", expectParity);
});

describe("device flow e tokens de CLI", () => {
  it("códigos de erro novos", () => {
    for (const code of ["TOKEN_REVOKED", "TOKEN_EXPIRED", "TENANT_SUSPENDED"]) {
      expect(contracts.ERROR_CODES).toContain(code);
    }
  });

  it("userCode segue o padrão do contrato", () => {
    expect(contracts.userCodeSchema.safeParse("ABCD-1234").success).toBe(true);
    for (const value of ["abcd-1234", "ABCD1234", "ABC-1234", "ABCD-12345"]) {
      expect(contracts.userCodeSchema.safeParse(value).success).toBe(false);
    }
  });

  it("início do fluxo exige rótulo e versão", () => {
    const parse = contracts.deviceAuthorizationInputSchema.safeParse;
    expect(parse({ clientLabel: "notebook-ana", pluginVersion: "0.1.0" }).success).toBe(true);
    expect(parse({ clientLabel: "", pluginVersion: "0.1.0" }).success).toBe(false);
    expect(parse({ clientLabel: "x".repeat(121), pluginVersion: "0.1.0" }).success).toBe(false);
    expect(parse({ clientLabel: "notebook-ana" }).success).toBe(false);
  });

  it("confirmação aceita corpo vazio ou com tenantId", () => {
    const parse = contracts.deviceApprovalInputSchema.safeParse;
    expect(parse({}).success).toBe(true);
    expect(parse({ tenantId: "5b0e8d6e-6d0f-4f0e-9d57-0c1e6f3a2b11" }).success).toBe(true);
    expect(parse({ tenantId: "acme" }).success).toBe(false);
  });

  it("query de GET /cli/tokens e de GET /repositories/resolve", () => {
    expect(contracts.cliTokenListQuerySchema.safeParse({}).success).toBe(true);
    expect(contracts.cliTokenListQuerySchema.safeParse({ userId: "ana" }).success).toBe(false);
    expect(contracts.resolveRepositoryQuerySchema.safeParse({}).success).toBe(false);
    expect(
      contracts.resolveRepositoryQuerySchema.safeParse({
        remoteUrl: "git@github.com:acme/payments.git",
      }).success,
    ).toBe(true);
  });

  it("prefixo do token de CLI", () => {
    expect(contracts.CLI_TOKEN_PREFIX).toBe("ipcli_");
  });
});
