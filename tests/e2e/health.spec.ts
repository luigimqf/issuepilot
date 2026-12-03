import { healthResponseSchema } from "@issue-pilot/contracts";
import { expect, test } from "@playwright/test";
import { apiUrl } from "./urls.js";

test("GET /health responde 200 com status ok", async ({ request }) => {
  const response = await request.get(`${apiUrl}/health`);

  expect(response.status()).toBe(200);
  expect(healthResponseSchema.parse(await response.json())).toEqual({ status: "ok" });
});
