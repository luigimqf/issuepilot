// Limite de buscas na base de conhecimento (feature 007): cada busca gera um embedding pago, e a ferramenta
// `search_knowledge` do plugin pode chamá-la em sequência.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, seedTenant, type SeededTenant, type TestApp } from "./helpers.js";

describe("POST /knowledge/search: limite por usuário", () => {
  let t: TestApp;
  let acme: SeededTenant;

  beforeAll(async () => {
    t = await createTestApp({
      config: (c) => ({
        ...c,
        rateLimits: { ...c.rateLimits, knowledgeSearchPerUserPerMinute: 2 },
      }),
    });
    acme = await seedTenant(t.db, {
      name: "Acme",
      users: {
        ana: { roles: [{ roleKey: "developer" }] },
        bia: { roles: [{ roleKey: "developer" }] },
      },
    });
  });
  afterAll(() => t.close());

  const search = (user: "ana" | "bia", body: unknown = { query: "posso logar CPF?" }) =>
    fetch(`${t.baseUrl}/knowledge/search`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${acme.users[user]!.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

  it("acima do limite: 429 com o texto da spec e Retry-After; outra pessoa não é afetada", async () => {
    // Requisição inválida não gera embedding e não conta.
    expect((await search("ana", { query: "ab" })).status).toBe(400);
    expect((await search("ana")).status).toBe(200);
    expect((await search("ana")).status).toBe(200);

    const blocked = await search("ana");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await blocked.json()).toEqual({
      code: "RATE_LIMITED",
      message: "Muitas buscas em pouco tempo. Tente de novo em instantes.",
    });
    expect(t.knowledge.embedder.calls.filter((c) => c.inputType === "query")).toHaveLength(2);

    expect((await search("bia")).status).toBe(200);
  });
});
