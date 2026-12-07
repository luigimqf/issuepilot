// T24 (feature 005): o e2e sobe o worker com o juiz fake de IA e um prefixo de fila próprio. Aqui, só pela
// API: criar duas regras em conflito e ver o aviso que a checagem de consistência grava. A tela fica em
// regras.spec.ts e no aceite (RF-009).
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { World } from "../support/world.js";

let db: DbClient;
let sql: postgres.Sql;

test.beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
  sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
});

test.afterAll(async () => {
  await db.close();
  await sql.end();
});

interface RuleBody {
  id: string;
  conflicts: Array<{ ruleId: string; ruleTitle: string; ruleVersion: number; explanation: string }>;
}

const CPF = "Logs devem incluir o CPF para rastreio";
const NO_PII = "Nunca registrar dados pessoais em logs";

test("o worker do e2e confere a consistência e a API devolve o aviso nas duas regras", async ({
  request,
}) => {
  test.setTimeout(60_000);
  const world = new World(request, db, sql);
  const tenant = await world.createTenant("Acme");
  const token = tenant.people.admin!.token;
  const create = async (title: string) => {
    const res = await world.call<RuleBody>("POST", "/rules", {
      token,
      body: {
        title,
        description: `Descrição de ${title}.`,
        category: "compliance",
        severity: "blocker",
        scopeType: "tenant",
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  const cpf = await create(CPF);
  const noPii = await create(NO_PII);

  // O job roda no worker depois do commit: a lista passa a trazer o aviso em alguns segundos.
  await expect
    .poll(
      async () => {
        const listed = await world.call<{ data: RuleBody[] }>("GET", "/rules", { token });
        return listed.body.data.map((rule) => rule.conflicts.length).sort();
      },
      { timeout: 30_000, intervals: [500, 1_000, 2_000] },
    )
    .toEqual([1, 1]);

  const listed = await world.call<{ data: RuleBody[] }>("GET", "/rules", { token });
  const byId = new Map(listed.body.data.map((rule) => [rule.id, rule]));
  expect(byId.get(noPii.id)!.conflicts[0]).toMatchObject({
    ruleId: cpf.id,
    ruleTitle: CPF,
    ruleVersion: 1,
  });
  expect(byId.get(cpf.id)!.conflicts[0]).toMatchObject({ ruleId: noPii.id, ruleTitle: NO_PII });
  expect(byId.get(cpf.id)!.conflicts[0]!.explanation).toMatch(/CPF/);
});
