// T25 (feature 005): script `pnpm db:seed:rules --tenant <slug>` (scripts/dev/seed-rules.ts) contra o banco de teste.
import { rulesRepo } from "@issue-pilot/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSeedRules } from "../../../scripts/dev/seed-rules.js";
import { createTestApp, eventsOf, seedTenant, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t?.close();
});

function run(args: string[], env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  return runSeedRules(
    args,
    { DATABASE_URL: process.env.DATABASE_URL, NODE_ENV: "test", ...env },
    { out: (l) => out.push(l), err: (l) => err.push(l) },
  ).then((code) => ({ code, out: out.join("\n"), err: err.join("\n") }));
}

const rulesOf = async (tenantId: string) =>
  (
    await t.db.withTenant(tenantId, (tx) =>
      rulesRepo.listRules(tx, { projectIds: null, page: 1, pageSize: 100 }),
    )
  ).rows;

const TITLES = [
  "Migrações precisam ser reversíveis",
  "Nunca registrar dados pessoais em logs",
  "Toda rota pública exige autenticação",
];

describe("pnpm db:seed:rules", () => {
  it("grava as três regras de exemplo, ativas na versão 1, com evento e ator system", async () => {
    const tenant = await seedTenant(t.db, { name: "Acme" });
    const result = await run(["--tenant", tenant.slug]);
    expect(result).toMatchObject({ code: 0, err: "" });
    expect(result.out).toContain(`3 regras de exemplo criadas em "Acme" (${tenant.slug}).`);

    const rules = await rulesOf(tenant.id);
    expect(rules.map((r) => r.title)).toEqual(TITLES);
    for (const rule of rules) {
      expect(rule).toMatchObject({
        status: "active",
        scopeType: "tenant",
        scopeId: null,
        currentVersion: 1,
        approvedBy: null,
      });
    }
    expect(rules.map((r) => [r.category, r.severity])).toEqual([
      ["architecture", "warning"],
      ["compliance", "blocker"],
      ["security", "blocker"],
    ]);
    const versions = await t.db.withTenant(tenant.id, (tx) =>
      rulesRepo.listRuleVersions(tx, rules[0]!.id),
    );
    expect(versions).toMatchObject([{ version: 1, createdBy: null }]);

    const events = await eventsOf(t.db, tenant.id, "rule.version_created");
    expect(events).toHaveLength(3);
    for (const event of events) {
      expect(event).toMatchObject({ actorType: "system", actorId: "db:seed:rules" });
      expect(event.ruleVersionIds).toHaveLength(1);
    }
  });

  it("segunda execução não duplica; regra já existente com o mesmo título é pulada", async () => {
    const tenant = await seedTenant(t.db, { name: "Acme" });
    expect((await run(["--tenant", tenant.slug])).code).toBe(0);
    const again = await run(["--tenant", tenant.slug]);
    expect(again).toMatchObject({ code: 0, err: "" });
    expect(again.out).toContain("Nenhuma regra criada: as 3 regras de exemplo já existem");
    expect(await rulesOf(tenant.id)).toHaveLength(3);
    expect(await eventsOf(t.db, tenant.id, "rule.version_created")).toHaveLength(3);
  });

  it("só o que falta é criado (título comparado sem diferenciar maiúsculas)", async () => {
    const tenant = await seedTenant(t.db, {
      name: "Acme",
      users: { lead: { roles: [{ roleKey: "tech_lead" }] } },
    });
    const existing = await fetch(`${t.baseUrl}/rules`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tenant.users.lead!.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        title: "NUNCA REGISTRAR DADOS PESSOAIS EM LOGS",
        description: "Versão da própria empresa.",
        category: "compliance",
        severity: "warning",
        scopeType: "tenant",
      }),
    });
    expect(existing.status).toBe(201);
    const result = await run(["--tenant", tenant.slug]);
    expect(result.out).toContain("2 regras de exemplo criadas");
    expect(result.out).toContain("1 já existia");
    expect(await rulesOf(tenant.id)).toHaveLength(3);
  });

  it("tenant inexistente falha com mensagem clara e nada é gravado", async () => {
    const result = await run(["--tenant", "nao-existe-0000"]);
    expect(result.code).toBe(1);
    expect(result.err).toBe('Tenant "nao-existe-0000" não encontrado. Confira o slug.');
  });

  it("recusa NODE_ENV=production", async () => {
    const tenant = await seedTenant(t.db, { name: "Acme" });
    const result = await run(["--tenant", tenant.slug], { NODE_ENV: "production" });
    expect(result.code).toBe(1);
    expect(result.err).toContain("não roda em produção");
    expect(await rulesOf(tenant.id)).toEqual([]);
  });

  it("uso incorreto (sem --tenant ou opção desconhecida) → código 2", async () => {
    const usage = "Uso: pnpm db:seed:rules --tenant <slug>";
    expect(await run([])).toMatchObject({ code: 2, err: usage });
    expect(await run(["--slug", "acme"])).toMatchObject({ code: 2, err: usage });
  });

  it("sem DATABASE_URL falha com mensagem clara", async () => {
    const result = await run(["--tenant", "acme"], { DATABASE_URL: undefined });
    expect(result.code).toBe(1);
    expect(result.err).toContain("DATABASE_URL");
  });
});
