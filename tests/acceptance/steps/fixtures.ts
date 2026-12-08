// Fixtures dos testes de aceite (playwright-bdd). Cada cenário tem seu próprio "world".
import { createDbClient, type DbClient } from "@issue-pilot/db";
import postgres from "postgres";
import { test as base, createBdd } from "playwright-bdd";
import { World } from "../../support/world.js";

export {
  FAKE_SESSION_COOKIE,
  PLATFORM_TOKEN,
  World,
  type Person,
  type TenantFixture,
} from "../../support/world.js";

export const test = base.extend<{ world: World }, { db: DbClient; sql: postgres.Sql }>({
  db: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
      await use(db);
      await db.close();
    },
    { scope: "worker" },
  ],
  sql: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      // Conexão crua como app_user, para os cenários de RLS no banco.
      const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      await use(sql);
      await sql.end();
    },
    { scope: "worker" },
  ],
  world: async ({ request, db, sql }, use) => {
    const world = new World(request, db, sql);
    await use(world);
    await world.dispose();
  },
});

export const { Given, When, Then } = createBdd(test);

type TestType = typeof test;
type StepFn = Extract<Parameters<typeof Given>[1], (...args: never[]) => unknown>;
const fixme = ($test: TestType, task: string) => $test.fixme(true, `pendente: ${task}`);

/**
 * Marca o cenário como pendente (fixme): o step depende de uma tarefa ou feature futura.
 * `params` é o número de parâmetros do step (o playwright-bdd confere a aridade da função).
 */
export function pending(task: string, params: 0 | 1 | 2 | 3 = 0): StepFn {
  return pendingFn(task, params) as unknown as StepFn;
}

function pendingFn(task: string, params: 0 | 1 | 2 | 3) {
  switch (params) {
    case 0:
      return async ({ $test }: { $test: TestType }) => fixme($test, task);
    case 1:
      return async ({ $test }: { $test: TestType }, _a: unknown) => fixme($test, task);
    case 2:
      return async ({ $test }: { $test: TestType }, _a: unknown, _b: unknown) => fixme($test, task);
    case 3:
      return async ({ $test }: { $test: TestType }, _a: unknown, _b: unknown, _c: unknown) =>
        fixme($test, task);
  }
}
