// Tokens de CLI no banco (feature 007; contracts/modelo-de-dados.md › CliToken).
// Roda contra Postgres real com o papel app_user. Cada execução cria tenants novos (ids aleatórios).
import { createHash, randomBytes, randomUUID } from "node:crypto";
import postgres, { type Sql, type TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

const app = postgres(requiredEnv("DATABASE_URL"), { max: 1, onnotice: () => {} });

afterAll(async () => {
  await app.end();
});

function asTenant<T>(
  sql: Sql,
  tenantId: string,
  fn: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

async function pgError(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await promise;
  } catch (err) {
    const e = err as { code?: string; constraint_name?: string };
    return { code: e.code, constraint: e.constraint_name };
  }
  throw new Error("era esperado um erro do Postgres");
}

type Fixture = {
  tenantId: string;
  tenantName: string;
  userId: string;
  workosUserId: string;
  tokenId: string;
  hash: Buffer;
};

const newHash = () => createHash("sha256").update(randomBytes(32)).digest();

/** `workosUserId` igual em dois tenants = a mesma pessoa em duas empresas. */
async function seedTenant(label: string, workosUserId = `user_${randomUUID()}`): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const f: Fixture = {
    tenantId: randomUUID(),
    tenantName: `${label} ${suffix}`,
    userId: randomUUID(),
    workosUserId,
    tokenId: randomUUID(),
    hash: newHash(),
  };
  await app.begin(async (tx) => {
    await tx`set local role platform_admin`;
    await tx`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${f.tenantId}, ${f.tenantName}, ${`${label}-${suffix}`}, ${`org_${f.tenantId}`})`;
  });
  await asTenant(app, f.tenantId, async (tx) => {
    await tx`
      insert into users (id, tenant_id, workos_user_id, email, name)
      values (${f.userId}, ${f.tenantId}, ${f.workosUserId}, ${`ana@${label}.com`}, 'Ana')`;
    await tx`
      insert into cli_tokens (id, tenant_id, user_id, token_hash, label, plugin_version, expires_at)
      values (${f.tokenId}, ${f.tenantId}, ${f.userId}, ${f.hash}, 'notebook-ana', '0.1.0',
              now() + interval '90 days')`;
  });
  return f;
}

let acme: Fixture;
let globex: Fixture;

beforeAll(async () => {
  acme = await seedTenant("acme");
  globex = await seedTenant("globex", acme.workosUserId);
});

describe("cli_tokens: RLS e permissões do app_user", () => {
  it("com o tenant de Acme, só os tokens de Acme", async () => {
    const rows = await asTenant(app, acme.tenantId, (tx) => tx`select id::text from cli_tokens`);
    expect(rows.map((r) => r.id)).toEqual([acme.tokenId]);
  });

  it("sem app.tenant_id, zero linhas", async () => {
    expect(await app`select 1 from cli_tokens`).toHaveLength(0);
  });

  it("não insere token com o tenant_id de outro tenant", async () => {
    const error = await pgError(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`
          insert into cli_tokens (id, tenant_id, user_id, token_hash, label, expires_at)
          values (${randomUUID()}, ${globex.tenantId}, ${globex.userId}, ${newHash()}, 'x', now())`,
      ),
    );
    expect(error.code).toBe("42501");
  });

  it("o usuário do token precisa ser do mesmo tenant (FK composta)", async () => {
    const error = await pgError(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`
          insert into cli_tokens (id, tenant_id, user_id, token_hash, label, expires_at)
          values (${randomUUID()}, ${acme.tenantId}, ${globex.userId}, ${newHash()}, 'x', now())`,
      ),
    );
    expect(error.code).toBe("23503");
  });

  it("token_hash é único", async () => {
    const error = await pgError(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`
          insert into cli_tokens (id, tenant_id, user_id, token_hash, label, expires_at)
          values (${randomUUID()}, ${acme.tenantId}, ${acme.userId}, ${acme.hash}, 'x', now())`,
      ),
    );
    expect(error).toEqual({ code: "23505", constraint: "cli_tokens_token_hash_key" });
  });

  it("revogar é UPDATE; o app_user não apaga token", async () => {
    const updated = await asTenant(
      app,
      acme.tenantId,
      (tx) => tx`update cli_tokens set last_used_at = now() where id = ${acme.tokenId}`,
    );
    expect(updated.count).toBe(1);
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) => tx`delete from cli_tokens where id = ${acme.tokenId}`),
    );
    expect(error.code).toBe("42501");
  });
});

describe("find_cli_token_by_hash (SECURITY DEFINER)", () => {
  it("acha o token sem app.tenant_id e devolve só o mínimo", async () => {
    const rows = await app`select * from find_cli_token_by_hash(${acme.hash})`;
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual([
      "expires_at",
      "id",
      "revoked_at",
      "tenant_id",
      "user_id",
    ]);
    expect(rows[0]).toMatchObject({
      id: acme.tokenId,
      tenant_id: acme.tenantId,
      user_id: acme.userId,
      revoked_at: null,
    });
  });

  it("hash desconhecido não devolve nada", async () => {
    expect(await app`select * from find_cli_token_by_hash(${newHash()})`).toHaveLength(0);
  });

  it("só o app_user executa a função", async () => {
    const [row] = await app`
      select has_function_privilege('public', 'find_cli_token_by_hash(bytea)', 'execute') as public_can,
             has_function_privilege('app_user', 'find_cli_token_by_hash(bytea)', 'execute') as app_can`;
    expect(row).toEqual({ public_can: false, app_can: true });
  });
});

describe("list_tenants_for_workos_user (SECURITY DEFINER)", () => {
  const list = (workosUserId: string) =>
    app`select tenant_id::text, name, user_id::text from list_tenants_for_workos_user(${workosUserId})`;

  it("as empresas ativas em que a pessoa está ativa, por nome", async () => {
    const rows = await list(acme.workosUserId);
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { tenant_id: acme.tenantId, name: acme.tenantName, user_id: acme.userId },
      { tenant_id: globex.tenantId, name: globex.tenantName, user_id: globex.userId },
    ]);
  });

  it("pessoa desconhecida não tem empresa", async () => {
    expect(await list(`user_${randomUUID()}`)).toHaveLength(0);
  });

  it("ignora tenant suspenso e usuário desativado", async () => {
    const person = `user_${randomUUID()}`;
    const active = await seedTenant("ativo", person);
    const suspended = await seedTenant("suspenso", person);
    const deactivated = await seedTenant("desativado", person);
    await app.begin(async (tx) => {
      await tx`set local role platform_admin`;
      await tx`update tenants set status = 'suspended' where id = ${suspended.tenantId}`;
    });
    await asTenant(
      app,
      deactivated.tenantId,
      (tx) => tx`update users set status = 'deactivated' where id = ${deactivated.userId}`,
    );
    const rows = await list(person);
    expect(rows.map((r) => r.tenant_id)).toEqual([active.tenantId]);
  });
});
