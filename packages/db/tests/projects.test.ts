// Repositórios e entregas de webhook no banco (feature 003; contracts/modelo-de-dados.md).
// Roda contra Postgres real com o papel app_user. Cada execução cria tenants novos (slugs e ids aleatórios).
import { randomUUID } from "node:crypto";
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

type Fixture = {
  tenantId: string;
  userId: string;
  projectId: string;
  repositoryId: string;
  deliveryId: string;
  githubIntegrationId: string;
  jiraIntegrationId: string;
  installationId: string;
};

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

const randomId = () => String(Math.floor(Math.random() * 1e12));

async function insertRepository(
  tx: TransactionSql,
  values: {
    tenantId: string;
    projectId: string;
    externalId?: string;
    fullName?: string;
    id?: string;
  },
) {
  const id = values.id ?? randomUUID();
  const externalId = values.externalId ?? randomId();
  await tx`
    insert into repositories (id, tenant_id, project_id, provider, external_id, full_name, default_branch)
    values (${id}, ${values.tenantId}, ${values.projectId}, 'github', ${externalId},
            ${values.fullName ?? `acme/repo-${externalId}`}, 'main')`;
  return id;
}

async function insertDelivery(
  tx: TransactionSql,
  values: { tenantId: string; deliveryId?: string; id?: string },
) {
  const id = values.id ?? randomUUID();
  await tx`
    insert into webhook_deliveries (id, tenant_id, provider, delivery_id, event_type, status)
    values (${id}, ${values.tenantId}, 'github', ${values.deliveryId ?? randomUUID()}, 'push', 'processed')`;
  return id;
}

async function seedTenant(label: string): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const f: Fixture = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    projectId: randomUUID(),
    repositoryId: randomUUID(),
    deliveryId: randomUUID(),
    githubIntegrationId: randomUUID(),
    jiraIntegrationId: randomUUID(),
    installationId: randomId(),
  };
  await app.begin(async (tx) => {
    await tx`set local role platform_admin`;
    await tx`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${f.tenantId}, ${label}, ${`${label}-${suffix}`}, ${`org_${label}_${suffix}`})`;
  });
  await asTenant(app, f.tenantId, async (tx) => {
    await tx`
      insert into users (id, tenant_id, workos_user_id, email, name)
      values (${f.userId}, ${f.tenantId}, ${`user_${label}_${suffix}`}, ${`admin-${suffix}@${label}.com`}, 'Admin')`;
    await tx`
      insert into projects (id, tenant_id, name, issue_tracker_project_key)
      values (${f.projectId}, ${f.tenantId}, 'Pagamentos', 'PAG')`;
    await insertRepository(tx, {
      id: f.repositoryId,
      tenantId: f.tenantId,
      projectId: f.projectId,
    });
    await insertDelivery(tx, { id: f.deliveryId, tenantId: f.tenantId });
    await tx`
      insert into integrations (id, tenant_id, kind, provider, status, external_account, external_account_id,
                                granted_scopes, connected_by)
      values (${f.githubIntegrationId}, ${f.tenantId}, 'git', 'github', 'connected', 'acme',
              ${f.installationId}, ${["contents:read"]}, ${f.userId}),
             (${f.jiraIntegrationId}, ${f.tenantId}, 'issue_tracker', 'jira', 'connected',
              'https://acme.atlassian.net', ${`cloud-${suffix}`}, ${["read:jira-work"]}, ${f.userId})`;
  });
  return f;
}

let acme: Fixture;
let globex: Fixture;

beforeAll(async () => {
  acme = await seedTenant("acme");
  globex = await seedTenant("globex");
});

const TABLES = [
  ["repositories", "repositoryId"],
  ["webhook_deliveries", "deliveryId"],
] as const;

describe("RLS nas tabelas da feature 003", () => {
  it.each(TABLES)("%s: com o tenant de Acme, só linhas de Acme", async (table, idKey) => {
    const rows = await asTenant(
      app,
      acme.tenantId,
      (tx) => tx`select id::text, tenant_id::text from ${tx(table)}`,
    );
    expect(new Set(rows.map((r) => r.tenant_id))).toEqual(new Set([acme.tenantId]));
    expect(rows.map((r) => r.id)).toContain(acme[idKey]);
    expect(rows.map((r) => r.id)).not.toContain(globex[idKey]);
  });

  it.each(TABLES)("%s: sem app.tenant_id, zero linhas", async (table) => {
    const rows = await app.begin((tx) => tx`select 1 from ${tx(table)}`);
    expect(rows).toHaveLength(0);
  });

  it.each(TABLES)(
    "%s: depois de uma transação com tenant, a conexão sem tenant não vê nada",
    async (table) => {
      await asTenant(app, acme.tenantId, (tx) => tx`select 1 from ${tx(table)}`);
      const rows = await app.begin((tx) => tx`select 1 from ${tx(table)}`);
      expect(rows).toHaveLength(0);
    },
  );

  it.each(TABLES)(
    "%s: com o tenant de Acme, não altera nem apaga linha de Globex",
    async (table, idKey) => {
      const result = await asTenant(app, acme.tenantId, async (tx) => {
        const updated =
          await tx`update ${tx(table)} set tenant_id = tenant_id where id = ${globex[idKey]}`;
        const deleted = await tx`delete from ${tx(table)} where id = ${globex[idKey]}`;
        return [updated.count, deleted.count];
      });
      expect(result).toEqual([0, 0]);
    },
  );

  it("não insere repositório com tenant_id de outro tenant", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertRepository(tx, { tenantId: globex.tenantId, projectId: globex.projectId }),
      ),
    );
    expect(error.code).toBe("42501");
  });

  it("não insere entrega com tenant_id de outro tenant", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) => insertDelivery(tx, { tenantId: globex.tenantId })),
    );
    expect(error.code).toBe("42501");
  });
});

describe("repositories: restrições", () => {
  it("nasce com claude_md_status unknown e sem seções faltando", async () => {
    const [row] = await asTenant(
      app,
      acme.tenantId,
      (tx) => tx`
        select claude_md_status, claude_md_commit_sha, claude_md_checked_at
        from repositories where id = ${acme.repositoryId}`,
    );
    expect(row).toEqual({
      claude_md_status: "unknown",
      claude_md_commit_sha: null,
      claude_md_checked_at: null,
    });
  });

  it("o mesmo repositório do GitHub não entra duas vezes no tenant", async () => {
    const externalId = randomId();
    const error = await pgError(
      asTenant(app, acme.tenantId, async (tx) => {
        await insertRepository(tx, {
          tenantId: acme.tenantId,
          projectId: acme.projectId,
          externalId,
        });
        await insertRepository(tx, {
          tenantId: acme.tenantId,
          projectId: acme.projectId,
          externalId,
        });
      }),
    );
    expect(error).toMatchObject({
      code: "23505",
      constraint: "repositories_tenant_id_provider_external_id_key",
    });
  });

  it("full_name é único no tenant", async () => {
    const fullName = `acme/repo-${randomUUID()}`;
    const error = await pgError(
      asTenant(app, acme.tenantId, async (tx) => {
        await insertRepository(tx, {
          tenantId: acme.tenantId,
          projectId: acme.projectId,
          fullName,
        });
        await insertRepository(tx, {
          tenantId: acme.tenantId,
          projectId: acme.projectId,
          fullName,
        });
      }),
    );
    expect(error).toMatchObject({
      code: "23505",
      constraint: "repositories_tenant_id_full_name_key",
    });
  });

  it("o mesmo repositório pode estar em dois tenants", async () => {
    const externalId = randomId();
    await asTenant(app, acme.tenantId, (tx) =>
      insertRepository(tx, { tenantId: acme.tenantId, projectId: acme.projectId, externalId }),
    );
    await asTenant(app, globex.tenantId, (tx) =>
      insertRepository(tx, { tenantId: globex.tenantId, projectId: globex.projectId, externalId }),
    );
  });

  it("projeto de outro tenant é recusado (FK composta)", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertRepository(tx, { tenantId: acme.tenantId, projectId: globex.projectId }),
      ),
    );
    expect(error).toMatchObject({ code: "23503", constraint: "repositories_project_fk" });
  });
});

describe("webhook_deliveries: restrições", () => {
  it("a mesma entrega não é gravada duas vezes no tenant", async () => {
    const deliveryId = randomUUID();
    const error = await pgError(
      asTenant(app, acme.tenantId, async (tx) => {
        await insertDelivery(tx, { tenantId: acme.tenantId, deliveryId });
        await insertDelivery(tx, { tenantId: acme.tenantId, deliveryId });
      }),
    );
    expect(error).toMatchObject({
      code: "23505",
      constraint: "webhook_deliveries_tenant_id_provider_delivery_id_key",
    });
  });
});

describe("funções SECURITY DEFINER da feature 003", () => {
  it("integration_by_github_installation devolve só tenant e integração, sem tenant definido", async () => {
    const rows = await app`
      select * from integration_by_github_installation(${acme.installationId})`;
    expect(rows).toEqual([{ tenant_id: acme.tenantId, integration_id: acme.githubIntegrationId }]);
  });

  it("integration_by_github_installation ignora instalação desconhecida e integração desconectada", async () => {
    expect(await app`select * from integration_by_github_installation(${randomId()})`).toEqual([]);
    const installationId = randomId();
    await asTenant(
      app,
      globex.tenantId,
      (tx) => tx`
        insert into integrations (id, tenant_id, kind, provider, status, external_account, external_account_id,
                                  granted_scopes, connected_by)
        values (${randomUUID()}, ${globex.tenantId}, 'git', 'github', 'disconnected', 'old', ${installationId},
                ${[]}, ${globex.userId})
        on conflict (tenant_id, kind) do update set status = 'disconnected', external_account_id = ${installationId}`,
    );
    expect(await app`select * from integration_by_github_installation(${installationId})`).toEqual(
      [],
    );
  });

  it("jira_integrations_connected lista só integrações Jira conectadas", async () => {
    const rows =
      await app`select tenant_id::text, integration_id::text from jira_integrations_connected()`;
    const ids = rows.map((r) => r.integration_id);
    expect(ids).toContain(acme.jiraIntegrationId);
    expect(ids).not.toContain(acme.githubIntegrationId);
    await asTenant(
      app,
      acme.tenantId,
      (tx) => tx`update integrations set status = 'error' where id = ${acme.jiraIntegrationId}`,
    );
    const after = await app`select integration_id::text from jira_integrations_connected()`;
    expect(after.map((r) => r.integration_id)).not.toContain(acme.jiraIntegrationId);
  });
});
