// RF-001 — Isolamento multi-tenant.
import { expect } from "@playwright/test";
import { Given, pending, Then, When } from "./fixtures.js";

Given(
  "os tenants {string} e {string}, cada um com um projeto e um usuário Tenant Admin",
  async ({ world }, first: string, second: string) => {
    await world.createTenant(first, { projects: [`Projeto ${first}`] });
    await world.createTenant(second, { projects: [`Projeto ${second}`] });
  },
);

Given("que estou autenticado como Tenant Admin de {string}", async ({ world }, name: string) => {
  world.meTenant = world.tenants[name]!;
  world.me = world.meTenant.people.admin!;
});

When("listo os usuários", async ({ world }) => {
  await world.call("GET", "/users", { token: world.me!.token });
});

Then("vejo apenas os usuários de {string}", async ({ world }, name: string) => {
  const tenant = world.tenants[name]!;
  expect(world.last?.status).toBe(200);
  const { data } = world.last!.body as { data: Array<{ id: string; email: string }> };
  expect(data.map((u) => u.id)).toContain(tenant.people.admin!.id);
  for (const user of data) expect(user.email.endsWith(`@${tenant.slug}.test`)).toBe(true);
});

When(/^faço PATCH \/users\/\{id\} de um usuário de "([^"]*)"$/, async ({ world }, name: string) => {
  const other = world.tenants[name]!.people.admin!;
  await world.call("PATCH", `/users/${other.id}`, {
    token: world.me!.token,
    body: { status: "active" },
  });
});

Then("recebo {int} com code {string}", async ({ world }, status: number, code: string) => {
  expect(world.last?.status).toBe(status);
  expect(world.last?.body).toMatchObject({ code });
});

// Dependem da API de projetos (feature 003).
When("listo os projetos", pending("feature 003"));
Then("vejo apenas o projeto de {string}", pending("feature 003", 1));
When("peço o projeto de {string} pelo id", pending("feature 003", 1));

Given(
  "uma conexão com o papel {string} sem {string} definido",
  async ({ world }, role: string, setting: string) => {
    const [row] = await world.sql`select current_user as role`;
    expect(row?.role).toBe(role);
    expect(setting).toBe("app.tenant_id");
    world.data.tenantId = undefined;
  },
);

Given(
  "uma conexão com o papel {string} e {string} de {string}",
  async ({ world }, role: string, setting: string, name: string) => {
    const [row] = await world.sql`select current_user as role`;
    expect(row?.role).toBe(role);
    expect(setting).toBe("app.tenant_id");
    world.data.tenantId = world.tenants[name]!.id;
  },
);

When("ela consulta a tabela {string}", async ({ world }, table: string) => {
  const tenantId = world.data.tenantId as string | undefined;
  const rows = await world.sql.begin(async (tx) => {
    if (tenantId) await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    return tx`select tenant_id::text from ${tx(table)}`;
  });
  world.rows = [...rows] as Array<Record<string, unknown>>;
});

Then("nenhuma linha é retornada", async ({ world }) => {
  expect(world.rows).toHaveLength(0);
});

Then("só linhas com o tenant_id de {string} são retornadas", async ({ world }, name: string) => {
  const tenantId = world.tenants[name]!.id;
  expect(world.rows!.length).toBeGreaterThan(0);
  expect(new Set(world.rows!.map((r) => r.tenant_id))).toEqual(new Set([tenantId]));
});

Given(
  "um evento gravado em {string} de {string}",
  async ({ world }, table: string, name: string) => {
    const tenantId = world.tenants[name]!.id;
    const [event] = await world.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
      return tx`select id from ${tx(table)} order by id limit 1`;
    });
    expect(event).toBeDefined();
    world.data.event = { table, tenantId, id: event!.id };
  },
);

When("o papel {string} tenta alterá-lo ou apagá-lo", async ({ world }, role: string) => {
  const { table, tenantId, id } = world.data.event as {
    table: string;
    tenantId: string;
    id: string;
  };
  const attempt = (statement: "update" | "delete") =>
    world.sql
      .begin(async (tx) => {
        const [row] = await tx`select current_user as role`;
        expect(row?.role).toBe(role);
        await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
        if (statement === "update") {
          await tx`update ${tx(table)} set event_type = 'adulterado' where id = ${id}`;
        } else {
          await tx`delete from ${tx(table)} where id = ${id}`;
        }
        return null;
      })
      .catch((error: unknown) => error);
  world.data.errors = [await attempt("update"), await attempt("delete")];
});

Then("o banco recusa a operação", async ({ world }) => {
  const errors = world.data.errors as unknown[];
  expect(errors).toHaveLength(2);
  for (const error of errors)
    expect(String((error as Error)?.message)).toMatch(/permission denied/);
});
