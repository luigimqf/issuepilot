import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (rotas da feature 001).

const pairs: ParityPair[] = [
  ["#/components/schemas/RoleKey", contracts.roleKeySchema, "output"],
  ["#/components/schemas/Permission", contracts.permissionSchema, "output"],
  ["#/components/schemas/Tenant", contracts.tenantSchema, "output"],
  ["#/components/schemas/TenantCreateInput", contracts.tenantCreateInputSchema, "input"],
  ["#/components/schemas/TenantSettingsInput", contracts.tenantSettingsInputSchema, "input"],
  ["#/components/schemas/Me", contracts.meSchema, "output"],
  ["#/components/schemas/User", contracts.userSchema, "output"],
  ["#/components/schemas/Role", contracts.roleSchema, "output"],
  ["#/components/schemas/RoleAssignment", contracts.roleAssignmentSchema, "output"],
  ["#/components/schemas/RoleAssignmentInput", contracts.roleAssignmentInputSchema, "input"],
  ["#/components/schemas/Invitation", contracts.invitationSchema, "output"],
  ["#/components/schemas/InvitationInput", contracts.invitationInputSchema, "input"],
  ["#/components/schemas/PageMeta", contracts.pageMetaSchema, "output"],
  ["#/components/schemas/Error", contracts.errorSchema, "output"],
  [body("/platform/tenants/{tenantId}", "patch"), contracts.tenantStatusInputSchema, "input"],
  [body("/users/{userId}", "patch"), contracts.userUpdateInputSchema, "input"],
  [ok("/platform/tenants", "get"), contracts.tenantListSchema, "output"],
  [ok("/users", "get"), contracts.userListSchema, "output"],
  [ok("/roles", "get"), contracts.roleListSchema, "output"],
  [ok("/invitations", "get"), contracts.invitationListSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (feature 001)", () => {
  it.each(pairs)("%s", expectParity);
});

describe("mensagens da spec", () => {
  it("e-mail inválido no convite", () => {
    const result = contracts.invitationInputSchema.safeParse({ email: "ana@", roles: [{ roleKey: "developer" }] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Informe um e-mail válido.");
  });

  it("limite de iterações fora de 1–10", () => {
    for (const gateIterationLimit of [0, 11]) {
      const result = contracts.tenantSettingsInputSchema.safeParse({ gateIterationLimit });
      expect(result.error?.issues[0]?.message).toBe("O limite precisa estar entre 1 e 10.");
    }
  });

  it("PATCH /users exige ao menos um campo", () => {
    expect(contracts.userUpdateInputSchema.safeParse({}).success).toBe(false);
    expect(contracts.userUpdateInputSchema.safeParse({ status: "active" }).success).toBe(true);
  });

  it("PATCH /users recusa a conta do Jira, sozinha ou com outro campo (feature 016)", () => {
    for (const input of [
      { issueTrackerAccountId: "acc-1" },
      { issueTrackerAccountId: null },
      { status: "active", issueTrackerAccountId: "acc-1" },
    ]) {
      expect(contracts.userUpdateInputSchema.safeParse(input).success).toBe(false);
    }
  });
});
