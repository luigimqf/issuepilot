import type { INestApplication } from "@nestjs/common";
import { healthResponseSchema } from "@issue-pilot/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("GET /api/health", () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    app = await createApp();
    app.useLogger(false);
    await app.listen(0);
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("responde 200 com o corpo do contrato, sem autenticação", async () => {
    const response = await fetch(`${baseUrl}/api/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/application\/json/);
    expect(healthResponseSchema.parse(await response.json())).toEqual({ status: "ok" });
  });
});
