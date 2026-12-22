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

describe("migração 0021_gates (feature 013)", () => {
  it("gate_runs tem RLS forçado, a policy com nullif e só SELECT e INSERT para o app_user", async () => {
    const [table] = await migrator<
      Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`
      select relrowsecurity, relforcerowsecurity from pg_class where relname = 'gate_runs'`;
    expect(table).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const [policy] = await migrator<Array<{ qual: string; with_check: string }>>`
      select qual, with_check from pg_policies
      where tablename = 'gate_runs' and policyname = 'tenant_isolation'`;
    expect(policy?.qual).toMatch(/NULLIF\(current_setting\('app\.tenant_id'/i);
    expect(policy?.with_check).toMatch(/NULLIF\(current_setting\('app\.tenant_id'/i);
    const grants = await migrator<Array<{ privilege_type: string }>>`
      select privilege_type from information_schema.role_table_grants
      where table_name = 'gate_runs' and grantee = 'app_user' order by privilege_type`;
    expect(grants.map((g) => g.privilege_type)).toEqual(["INSERT", "SELECT"]);
  });

  it("as tarefas antigas ficam no ciclo 0", async () => {
    const [column] = await migrator<Array<{ column_default: string; is_nullable: string }>>`
      select column_default, is_nullable from information_schema.columns
      where table_name = 'issues' and column_name = 'gate_cycle'`;
    expect(column).toEqual({ column_default: "0", is_nullable: "NO" });
  });
});

describe("migração 0014_issues (feature 009)", () => {
  it("issues tem RLS forçado e o app_user não apaga tarefas", async () => {
    const [table] = await migrator<
      Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`
      select relrowsecurity, relforcerowsecurity from pg_class where relname = 'issues'`;
    expect(table).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const grants = await migrator<Array<{ privilege_type: string }>>`
      select privilege_type from information_schema.role_table_grants
      where table_name = 'issues' and grantee = 'app_user' order by privilege_type`;
    expect(grants.map((g) => g.privilege_type)).toEqual(["INSERT", "SELECT", "UPDATE"]);
  });

  it("a policy do tenant usa nullif(current_setting(...))", async () => {
    const [policy] = await migrator<Array<{ qual: string; with_check: string }>>`
      select qual, with_check from pg_policies
      where tablename = 'issues' and policyname = 'tenant_isolation'`;
    expect(policy?.qual).toMatch(/NULLIF\(current_setting\('app\.tenant_id'/i);
    expect(policy?.with_check).toMatch(/NULLIF\(current_setting\('app\.tenant_id'/i);
  });

  it("external_sync_status só aceita os três valores e nasce pending", async () => {
    const [column] = await migrator<Array<{ column_default: string }>>`
      select column_default from information_schema.columns
      where table_name = 'issues' and column_name = 'external_sync_status'`;
    expect(column?.column_default).toMatch(/pending/);
    const [check] = await migrator<Array<{ def: string }>>`
      select pg_get_constraintdef(oid) as def from pg_constraint
      where conname = 'issues_external_sync_status_check'`;
    expect(check?.def).toMatch(/synced/);
    expect(check?.def).toMatch(/failed/);
  });

  it("ai_usage_records.issue_id tem FK composta para issues", async () => {
    const [fk] = await migrator<Array<{ def: string }>>`
      select pg_get_constraintdef(oid) as def from pg_constraint
      where conname = 'ai_usage_records_issue_fk'`;
    expect(fk?.def).toMatch(
      /FOREIGN KEY \(tenant_id, issue_id\) REFERENCES issues\(tenant_id, id\)/,
    );
  });

  it("as funções sem tenant existem e o app_user pode executá-las", async () => {
    const functions = await migrator<Array<{ proname: string; prosecdef: boolean }>>`
      select proname, prosecdef from pg_proc
      where proname in ('issues_spec_generating_timed_out', 'issues_pending_sync',
        'jira_integration_by_id', 'jira_integrations_by_webhook', 'purge_webhook_deliveries')
      order by proname`;
    expect(functions.map((f) => f.proname)).toEqual([
      "issues_pending_sync",
      "issues_spec_generating_timed_out",
      "jira_integrations_by_webhook",
      "purge_webhook_deliveries",
    ]);
    expect(functions.every((f) => f.prosecdef)).toBe(true);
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

describe("migração 0016_issue_intake (feature 010)", () => {
  it("issues ganha dor_result (três valores) e external_sync_requested_at (obrigatória, padrão now())", async () => {
    const columns = await migrator<
      Array<{ column_name: string; is_nullable: string; column_default: string | null }>
    >`
      select column_name, is_nullable, column_default from information_schema.columns
      where table_name = 'issues' and column_name in ('dor_result', 'external_sync_requested_at')
      order by column_name`;
    expect(columns.map((c) => [c.column_name, c.is_nullable])).toEqual([
      ["dor_result", "YES"],
      ["external_sync_requested_at", "NO"],
    ]);
    expect(columns[1]?.column_default).toMatch(/now\(\)/);
    const [check] = await migrator<Array<{ def: string }>>`
      select pg_get_constraintdef(oid) as def from pg_constraint
      where conname = 'issues_dor_result_check'`;
    for (const value of ["passed", "missing_fields", "no_template"]) {
      expect(check?.def).toContain(value);
    }
  });

  it("issues continua com RLS forçado depois do preenchimento da coluna", async () => {
    const [table] = await migrator<Array<{ relforcerowsecurity: boolean }>>`
      select relforcerowsecurity from pg_class where relname = 'issues'`;
    expect(table?.relforcerowsecurity).toBe(true);
  });

  it("a varredura compara o pedido de sincronização, não updated_at", async () => {
    const [fn] = await migrator<Array<{ def: string }>>`
      select pg_get_functiondef(p.oid) as def from pg_proc p where p.proname = 'issues_pending_sync'`;
    expect(fn?.def).toContain("external_sync_requested_at");
    expect(fn?.def).not.toContain("updated_at");
    const [grant] = await migrator<Array<{ can: boolean }>>`
      select has_function_privilege('app_user', 'issues_pending_sync(timestamptz)', 'execute') as can`;
    expect(grant?.can).toBe(true);
  });
});

describe("índices da auditoria (feature 015, migração 0023)", () => {
  it("domain_events tem os índices por projeto e por ator, com o tenant na frente", async () => {
    const rows = await migrator<Array<{ indexname: string; indexdef: string }>>`
      select indexname, indexdef from pg_indexes
      where tablename = 'domain_events' and indexname like 'domain_events_tenant_%' order by indexname`;
    const byName = new Map(rows.map((row) => [row.indexname, row.indexdef]));
    expect(byName.get("domain_events_tenant_project_occurred_idx")).toMatch(
      /\(tenant_id, project_id, occurred_at\)/,
    );
    expect(byName.get("domain_events_tenant_actor_occurred_idx")).toMatch(
      /\(tenant_id, actor_id, occurred_at\)/,
    );
  });
});
