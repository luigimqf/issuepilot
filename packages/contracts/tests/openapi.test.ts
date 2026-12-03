import { describe, expect, it } from "vitest";
import { loadOpenApi, operations, resolvePointer, validateOpenApi } from "../scripts/openapi.js";

const doc = loadOpenApi();

describe("contracts/openapi.yaml", () => {
  it("é válido e todas as $ref resolvem", () => {
    expect(validateOpenApi(doc)).toEqual([]);
  });

  it("rotas /platform/* aceitam só o token de plataforma", () => {
    expect(doc.components.securitySchemes).toHaveProperty("platformToken");
    const platformOps = operations(doc).filter(([path]) => path.startsWith("/platform/"));
    expect(platformOps.length).toBeGreaterThan(0);
    for (const [, , op] of platformOps) {
      expect(op.security).toEqual([{ platformToken: [] }]);
    }
  });

  it("nenhuma rota fora de /platform/* aceita o token de plataforma", () => {
    const others = operations(doc).filter(([path]) => !path.startsWith("/platform/"));
    for (const [, , op] of others) {
      expect(JSON.stringify(op.security ?? [])).not.toContain("platformToken");
    }
  });

  it("documenta os códigos de erro da feature 001", () => {
    const description = String(resolvePointer(doc, "#/components/schemas/Error/properties/code/description"));
    for (const code of ["INVITATION_EXPIRED", "NO_TENANT", "LAST_TENANT_ADMIN", "FORBIDDEN", "NOT_FOUND"]) {
      expect(description).toContain(code);
    }
  });

  it("GET /me documenta convite expirado (410) e autenticado sem tenant (403)", () => {
    const me = doc.paths["/me"]?.get as { responses: Record<string, unknown> };
    expect(me.responses["410"]).toEqual({ $ref: "#/components/responses/InvitationExpired" });
    expect(me.responses["403"]).toBeDefined();
    expect(resolvePointer(doc, "#/components/responses/InvitationExpired")).toBeDefined();
  });
});

describe("POST /platform/tenants", () => {
  it("documenta o 500 INTERNAL_ERROR (falha do provedor com compensação)", () => {
    const op = doc.paths["/platform/tenants"]?.post as { responses: Record<string, unknown> };
    expect(op.responses["500"]).toEqual({ $ref: "#/components/responses/InternalError" });
    expect(resolvePointer(doc, "#/components/responses/InternalError")).toBeDefined();
  });
});
