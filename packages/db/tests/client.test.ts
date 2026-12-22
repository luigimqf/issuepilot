// withTenant / withPlatform / appendEvent contra Postgres real, com o papel da aplicação.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendEvent, createDbClient, enterTenant, type DbClient } from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;
const tenantA = randomUUID();
const tenantB = randomUUID();

async function createTenant(id: string) {
  const slug = `t-${id.slice(0, 8)}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${id}, ${`Tenant ${slug}`}, ${slug}, ${`org_${id}`})`),
  );
}

beforeAll(async () => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 2 });
  await createTenant(tenantA);
  await createTenant(tenantB);
});

afterAll(async () => {
  await client.close();
});

/** O Drizzle embrulha o erro do Postgres: a mensagem original fica em `cause`. */
const pgError = (message: RegExp) => ({
  cause: expect.objectContaining({ message: expect.stringMatching(message) }),
});

const setting = rawSql`select nullif(current_setting('app.tenant_id', true), '') as tenant, current_user as role`;

describe("withTenant", () => {
  it("define app.tenant_id da transação e roda como app_user", async () => {
    const [row] = await client.withTenant(tenantA, (tx) => tx.execute(setting));
    expect(row).toEqual({ tenant: tenantA, role: "app_user" });
  });

  it("só enxerga o próprio tenant", async () => {
    const rows = await client.withTenant(tenantA, (tx) =>
      tx.execute(rawSql`select id::text from tenants`),
    );
    expect(rows.map((r) => r.id)).toEqual([tenantA]);
  });

  it("desfaz tudo se a função falhar (rollback)", async () => {
    const projectId = randomUUID();
    await expect(
      client.withTenant(tenantA, async (tx) => {
        await tx.execute(
          rawSql`insert into projects (id, tenant_id, name) values (${projectId}, ${tenantA}, 'Rollback')`,
        );
        throw new Error("falha proposital");
      }),
    ).rejects.toThrow("falha proposital");
    const rows = await client.withTenant(tenantA, (tx) =>
      tx.execute(rawSql`select 1 from projects where id = ${projectId}`),
    );
    expect(rows).toHaveLength(0);
  });

  it("não deixa o tenant definido para a transação seguinte da mesma conexão", async () => {
    const single = createDbClient(requiredEnv("DATABASE_URL"), { max: 1 });
    try {
      await single.withTenant(tenantA, (tx) => tx.execute(rawSql`select 1`));
      const [row] = await single.db.transaction((tx) => tx.execute(setting));
      expect(row?.tenant).toBeNull();
    } finally {
      await single.close();
    }
  });

  it("recusa tenant que não é uuid", async () => {
    await expect(client.withTenant("acme", (tx) => tx.execute(rawSql`select 1`))).rejects.toThrow(
      /tenant/i,
    );
  });
});

describe("withPlatform", () => {
  it("roda como platform_admin, sem tenant", async () => {
    const [row] = await client.withPlatform((tx) => tx.execute(setting));
    expect(row).toEqual({ tenant: null, role: "platform_admin" });
  });

  it("lê tenants mas não lê users", async () => {
    const rows = await client.withPlatform((tx) =>
      tx.execute(rawSql`select 1 from tenants where id in (${tenantA}, ${tenantB})`),
    );
    expect(rows).toHaveLength(2);
    await expect(
      client.withPlatform((tx) => tx.execute(rawSql`select 1 from users`)),
    ).rejects.toMatchObject(pgError(/permission denied/));
  });

  it("enterTenant troca para app_user com o tenant na mesma transação", async () => {
    const [row] = await client.withPlatform(async (tx) => {
      await enterTenant(tx, tenantB);
      return tx.execute(setting);
    });
    expect(row).toEqual({ tenant: tenantB, role: "app_user" });
  });
});

describe("appendEvent", () => {
  it("grava o evento na transação do tenant", async () => {
    const id = await client.withTenant(tenantA, (tx) =>
      appendEvent(tx, {
        tenantId: tenantA,
        eventType: "tenant.settings_updated",
        actorType: "user",
        actorId: null,
        payload: { gateIterationLimit: 5 },
      }),
    );
    const rows = await client.withTenant(tenantA, (tx) =>
      tx.execute(rawSql`select event_type, payload from domain_events where id = ${id}`),
    );
    expect(rows).toEqual([
      { event_type: "tenant.settings_updated", payload: { gateIterationLimit: 5 } },
    ]);
  });

  it("não grava evento de outro tenant", async () => {
    await expect(
      client.withTenant(tenantA, (tx) =>
        appendEvent(tx, {
          tenantId: tenantB,
          eventType: "tenant.settings_updated",
          actorType: "system",
          actorId: null,
          payload: {},
        }),
      ),
    ).rejects.toMatchObject(pgError(/row-level security/));
  });
});

describe("login antes do tenant", () => {
  it("resolveTenantByWorkosOrg e findUserForLogin", async () => {
    expect(await client.resolveTenantByWorkosOrg(`org_${tenantA}`)).toEqual({
      tenantId: tenantA,
      status: "active",
    });
    expect(await client.resolveTenantByWorkosOrg("org_inexistente")).toBeNull();
    expect(await client.findUserForLogin(tenantA, "user_inexistente")).toBeNull();
  });
});
