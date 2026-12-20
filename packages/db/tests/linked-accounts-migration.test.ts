// Migração 0020 (feature 016) num banco descartável, com dados de antes dela: sobe, corrige os dados, desce e
// sobe de novo. `users` e `issues` têm FORCE ROW LEVEL SECURITY, então um UPDATE feito sem desligá-lo não
// alteraria nenhuma linha, e sem erro: só um teste com dados pega isso.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

const ROOT = resolve(import.meta.dirname, "..");
const TAG = "0020_linked_accounts";
const database = `issuepilot_mig_${randomUUID().slice(0, 8)}`;
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");
const inDatabase = (url: string) => Object.assign(new URL(url), { pathname: `/${database}` }).href;
const connect = (url: string) => postgres(url, { max: 1, onnotice: () => {} });

const admin = connect(requiredEnv("DATABASE_ADMIN_URL"));
let root: postgres.Sql;
let migrator: postgres.Sql;

const tags = (
  JSON.parse(read("migrations/meta/_journal.json")) as { entries: Array<{ tag: string }> }
).entries.map((entry) => entry.tag);
const apply = (path: string) => migrator.begin((tx) => tx.unsafe(read(path)));

const tenantA = randomUUID();
const tenantB = randomUUID();
const projectA = randomUUID();
/** Usuários de antes da migração, do mais antigo ao mais novo. */
const ids = {
  ana: randomUUID(),
  repetida: randomUUID(),
  saiu: randomUUID(),
  semConta: randomUUID(),
  outroTenant: randomUUID(),
};

beforeAll(async () => {
  await admin.unsafe(`CREATE DATABASE ${database}`);
  root = connect(inDatabase(requiredEnv("DATABASE_ADMIN_URL")));
  // Só a parte do banco (os papéis são do servidor e já existem): dono do schema, extensões e privilégios.
  await root.unsafe(read("bootstrap/roles.sql"));
  migrator = connect(inDatabase(requiredEnv("DATABASE_MIGRATOR_URL")));
  for (const tag of tags.slice(0, tags.indexOf(TAG) === -1 ? undefined : tags.indexOf(TAG))) {
    await apply(`migrations/${tag}.sql`);
  }

  for (const [id, slug] of [
    [tenantA, "a"],
    [tenantB, "b"],
  ] as const) {
    await root`insert into tenants (id, name, slug, workos_organization_id)
      values (${id}, ${`Tenant ${slug}`}, ${`tenant-${slug}`}, ${`org_${slug}`})`;
  }
  const user = (id: string, tenant: string, account: string | null, status: string, day: number) =>
    root`insert into users (id, tenant_id, workos_user_id, email, name, issue_tracker_account_id, status, created_at)
      values (${id}, ${tenant}, ${`wos_${id}`}, ${`${id}@exemplo.com`}, 'x', ${account}, ${status},
              ${new Date(Date.UTC(2026, 0, day))})`;
  await user(ids.ana, tenantA, "acc-1", "active", 1);
  await user(ids.repetida, tenantA, "acc-1", "active", 2);
  await user(ids.saiu, tenantA, "acc-2", "deactivated", 3);
  await user(ids.semConta, tenantA, null, "active", 4);
  await user(ids.outroTenant, tenantB, "acc-1", "active", 5);
  await root`insert into projects (id, tenant_id, name) values (${projectA}, ${tenantA}, 'Pagamentos')`;
  for (const [key, assignee] of [
    ["PAG-1", ids.ana],
    ["PAG-2", ids.saiu],
    ["PAG-3", ids.semConta],
    ["PAG-4", null],
  ] as const) {
    await root`insert into issues (id, tenant_id, project_id, external_provider, external_id, external_key,
        external_url, title, issue_type, state, state_changed_at, assignee_user_id)
      values (${randomUUID()}, ${tenantA}, ${projectA}, 'jira', ${key}, ${key}, 'https://x', 't', 'bug', 'ready',
              now(), ${assignee})`;
  }
}, 120_000);

afterAll(async () => {
  await migrator?.end();
  await root?.end();
  await admin.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  await admin.end();
  // Apagar o banco espera o checkpoint do Postgres: com os outros arquivos gravando em paralelo, passa dos 10 s
  // padrão do hook (o arquivo sozinho leva 1 s). O mesmo prazo do `beforeAll`.
}, 120_000);

const accounts = async () =>
  Object.fromEntries(
    (await root`select id, issue_tracker_account_id as account from users`).map((row) => [
      Object.entries(ids).find(([, id]) => id === row.id)![0],
      row.account as string | null,
    ]),
  );

const expected = {
  ana: "acc-1",
  repetida: null,
  saiu: null,
  semConta: null,
  outroTenant: "acc-1",
};

describe("migração 0020_linked_accounts", () => {
  it("corrige os dados antes do índice único: solta desativados e repetidos, guarda a conta do responsável", async () => {
    await apply(`migrations/${TAG}.sql`);
    expect(await accounts()).toEqual(expected);
    const issues = await root`
      select external_key as key, external_assignee_id as account, assignee_user_id is not null as assigned
      from issues order by 1`;
    expect(issues.map((row) => ({ ...row }))).toEqual([
      { key: "PAG-1", account: "acc-1", assigned: true },
      // A conta de quem foi desativado é guardada antes de ser solta: a pessoa continua responsável.
      { key: "PAG-2", account: "acc-2", assigned: true },
      { key: "PAG-3", account: null, assigned: true },
      { key: "PAG-4", account: null, assigned: false },
    ]);
  });

  it("uma conta por usuário do tenant, no banco; o FORCE ROW LEVEL SECURITY continua ligado", async () => {
    await expect(
      root`update users set issue_tracker_account_id = 'acc-1' where id = ${ids.semConta}`,
    ).rejects.toMatchObject({ code: "23505", constraint_name: "users_tracker_account_key" });
    const forced = await root`
      select relname from pg_class where relname in ('users', 'issues') and relforcerowsecurity order by 1`;
    expect(forced.map((row) => row.relname)).toEqual(["issues", "users"]);
  });

  it("desce e sobe de novo", async () => {
    await apply(`migrations/down/${TAG}.sql`);
    const columns = await root`
      select column_name from information_schema.columns
      where table_schema = 'public' and (
        (table_name = 'users' and column_name in ('issue_tracker_account_name',
          'issue_tracker_auto_link_disabled_at', 'first_steps_dismissed_at', 'first_steps_acknowledged'))
        or (table_name = 'issues' and column_name = 'external_assignee_id'))`;
    expect(columns).toHaveLength(0);
    const indexes = await root`
      select indexname from pg_indexes where tablename = 'users' and indexdef like '%issue_tracker_account_id%'`;
    expect(indexes.map((row) => row.indexname)).toEqual([
      "users_tenant_id_issue_tracker_account_id_idx",
    ]);
    await apply(`migrations/${TAG}.sql`);
    expect(await accounts()).toEqual(expected);
  });
});
