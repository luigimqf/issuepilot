import { describe, expect, it } from "vitest";
import { healthResponseSchema } from "../src/index.js";

describe("healthResponseSchema", () => {
  it("aceita a resposta do contrato", () => {
    expect(healthResponseSchema.parse({ status: "ok" })).toEqual({ status: "ok" });
  });

  it("rejeita resposta sem status", () => {
    expect(healthResponseSchema.safeParse({}).success).toBe(false);
  });
});
