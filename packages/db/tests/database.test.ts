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

describe("migração 0013_config_health (feature 008)", () => {
  it("repositories ganha os dois hashes do CLAUDE.md", async () => {
    const columns = await migrator<Array<{ column_name: string }>>`
      select column_name from information_schema.columns
      where table_name = 'repositories' and column_name like 'claude_md_%sha256'
      order by column_name`;
    expect(columns.map((c) => c.column_name)).toEqual([
      "claude_md_consistency_sha256",
      "claude_md_content_sha256",
    ]);
  });

  it("o único dos achados abertos inclui o repositório", async () => {
    const [index] = await migrator<Array<{ indexdef: string }>>`
      select indexdef from pg_indexes where indexname = 'consistency_findings_open_key'`;
    expect(index?.indexdef).toMatch(/UNIQUE/);
    expect(index?.indexdef).toMatch(/COALESCE\(repository_id/i);
    expect(index?.indexdef).toMatch(/resolved_at IS NULL/i);
    const [byRepository] = await migrator<Array<{ indexdef: string }>>`
      select indexdef from pg_indexes where indexname = 'consistency_findings_open_repository_idx'`;
    expect(byRepository?.indexdef).toMatch(/repository_id/);
  });

  it("tenants continua com RLS forçado depois da marcação do onboarding", async () => {
    const [table] = await migrator<
      Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`
      select relrowsecurity, relforcerowsecurity from pg_class where relname = 'tenants'`;
    expect(table).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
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
