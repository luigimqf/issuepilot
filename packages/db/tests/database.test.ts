import { sql as rawSql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { createDbClient } from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

// Conexões como a aplicação (app_user) e como as migrações (migrator).
const app = postgres(requiredEnv("DATABASE_URL"), { max: 1, onnotice: () => {} });
const migrator = postgres(requiredEnv("DATABASE_MIGRATOR_URL"), { max: 1, onnotice: () => {} });

afterAll(async () => {
  await Promise.all([app.end(), migrator.end()]);
});

describe("papéis do banco (db:bootstrap)", () => {
  it("app_user conecta sem superusuário e sem BYPASSRLS", async () => {
    const [role] = await app`
      select current_user as name, rolsuper, rolbypassrls from pg_roles where rolname = current_user`;
    expect(role).toEqual({ name: "app_user", rolsuper: false, rolbypassrls: false });
  });

  it("app_user não cria tabelas no schema public", async () => {
    await expect(app`create table skeleton_probe (id int)`).rejects.toThrow(/permission denied/);
  });

  it("migrator é dono do schema public e também não ignora RLS", async () => {
    const [role] = await migrator`
      select r.rolsuper, r.rolbypassrls, n.nspowner::regrole::text as public_owner
      from pg_roles r, pg_namespace n
      where r.rolname = current_user and n.nspname = 'public'`;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, public_owner: "migrator" });
  });

  it("platform_admin existe e não faz login", async () => {
    const [role] = await app`
      select rolcanlogin, rolbypassrls from pg_roles where rolname = 'platform_admin'`;
    expect(role).toEqual({ rolcanlogin: false, rolbypassrls: false });
  });

  it("extensões pgvector e citext instaladas", async () => {
    const rows =
      await app`select extname from pg_extension where extname in ('vector', 'citext') order by 1`;
    expect(rows.map((r) => r.extname)).toEqual(["citext", "vector"]);
  });

  it("app_user pode assumir platform_admin (SET ROLE) sem herdar seus privilégios", async () => {
    const [membership] = await app`
      select m.inherit_option, m.set_option
      from pg_auth_members m
      where m.roleid = 'platform_admin'::regrole and m.member = 'app_user'::regrole`;
    expect(membership).toEqual({ inherit_option: false, set_option: true });
  });
});

describe("migrações (db:migrate)", () => {
  it("a migração inicial foi aplicada", async () => {
    const [row] = await migrator`select count(*)::int as applied from drizzle.__drizzle_migrations`;
    expect(row?.applied).toBeGreaterThanOrEqual(1);
  });
});

describe("createDbClient", () => {
  it("executa consultas com o papel da aplicação", async () => {
    const client = createDbClient(requiredEnv("DATABASE_URL"), { max: 1 });
    try {
      const rows = await client.db.execute(rawSql`select current_user as name`);
      expect(rows[0]).toEqual({ name: "app_user" });
    } finally {
      await client.close();
    }
  });
});
