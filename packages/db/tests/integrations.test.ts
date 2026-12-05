// Integrações, chaves de dados e mapeamento de status no banco (feature 002; contracts/modelo-de-dados.md).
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
  integrationId: string;
  statusMappingId: string;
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

/** Código e constraint do erro do Postgres (postgres.js expõe os dois). */
async function pgError(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await promise;
  } catch (err) {
    const e = err as { code?: string; constraint_name?: string };
    return { code: e.code, constraint: e.constraint_name };
  }
  throw new Error("era esperado um erro do Postgres");
}

const installationIdFor = () => String(Math.floor(Math.random() * 1e12));

async function insertIntegration(
  tx: TransactionSql,
  f: { tenantId: string; userId: string },
  values: {
    id?: string;
    kind: "issue_tracker" | "git";
    provider: "jira" | "github";
    externalAccountId: string;
    status?: string;
  },
) {
  const id = values.id ?? randomUUID();
  await tx`
    insert into integrations (id, tenant_id, kind, provider, status, external_account, external_account_id,
                              granted_scopes, connected_by)
    values (${id}, ${f.tenantId}, ${values.kind}, ${values.provider}, ${values.status ?? "connected"},
            ${values.provider === "jira" ? "https://acme.atlassian.net" : "acme"}, ${values.externalAccountId},
            ${["read:jira-work"]}, ${f.userId})`;
  return id;
}

async function seedTenant(label: string): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const f: Fixture = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    projectId: randomUUID(),
    integrationId: randomUUID(),
    statusMappingId: randomUUID(),
    installationId: installationIdFor(),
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
    await insertIntegration(tx, f, {
      id: f.integrationId,
      kind: "git",
      provider: "github",
      externalAccountId: f.installationId,
    });
    await tx`
      insert into status_mappings (id, tenant_id, project_id, state, external_status, labels)
      values (${f.statusMappingId}, ${f.tenantId}, null, 'spec_review', null, ${["ip:spec_review"]})`;
    await tx`
      insert into tenant_data_keys (tenant_id, encrypted_data_key, master_key_ref)
      values (${f.tenantId}, ${Buffer.from("chave-cifrada")}, 'local')`;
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
  ["integrations", "id", "integrationId"],
  ["status_mappings", "id", "statusMappingId"],
  ["tenant_data_keys", "tenant_id", "tenantId"],
] as const;

describe("RLS nas tabelas da feature 002", () => {
  it.each(TABLES)("%s: com o tenant de Acme, só linhas de Acme", async (table, idColumn, idKey) => {
    const rows = await asTenant(
      app,
      acme.tenantId,
      (tx) => tx`select ${tx(idColumn)}::text as id, tenant_id::text from ${tx(table)}`,
    );
    expect(new Set(rows.map((r) => r.tenant_id))).toEqual(new Set([acme.tenantId]));
    expect(rows.map((r) => r.id)).toContain(acme[idKey]);
    expect(rows.map((r) => r.id)).not.toContain(globex[idKey]);
  });

  it.each(TABLES)("%s: sem app.tenant_id, zero linhas", async (table) => {
    const rows = await app.begin((tx) => tx`select 1 from ${tx(table)}`);
    expect(rows).toHaveLength(0);
  });

  it.each(TABLES.filter(([t]) => t !== "tenant_data_keys"))(
    "%s: com o tenant de Acme, não altera nem apaga linha de Globex",
    async (table, idColumn, idKey) => {
      const result = await asTenant(app, acme.tenantId, async (tx) => {
        const updated =
          await tx`update ${tx(table)} set tenant_id = tenant_id where ${tx(idColumn)} = ${globex[idKey]}`;
        const deleted = await tx`delete from ${tx(table)} where ${tx(idColumn)} = ${globex[idKey]}`;
        return [updated.count, deleted.count];
      });
      expect(result).toEqual([0, 0]);
    },
  );

  it("tenant_data_keys: o app_user não altera nem apaga chaves, nem do próprio tenant", async () => {
    for (const statement of ["update", "delete"] as const) {
      const error = await pgError(
        asTenant(app, acme.tenantId, (tx) =>
          statement === "update"
            ? tx`update tenant_data_keys set master_key_ref = 'outra' where tenant_id = ${acme.tenantId}`
            : tx`delete from tenant_data_keys where tenant_id = ${acme.tenantId}`,
        ),
      );
      expect(error.code).toBe("42501");
    }
  });

  it("não insere integração com tenant_id de outro tenant", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertIntegration(
          tx,
          { tenantId: globex.tenantId, userId: globex.userId },
          {
            kind: "issue_tracker",
            provider: "jira",
            externalAccountId: randomUUID(),
          },
        ),
      ),
    );
    expect(error.code).toBe("42501"); // violação da policy (WITH CHECK)
  });

  it("não insere chave de dados para outro tenant", async () => {
    const error = await pgError(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`
          insert into tenant_data_keys (tenant_id, encrypted_data_key, master_key_ref)
          values (${globex.tenantId}, ${Buffer.from("x")}, 'local')`,
      ),
    );
    expect(error.code).toBe("42501");
  });
});

describe("integrations: restrições", () => {
  it("uma integração por tipo no tenant", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertIntegration(tx, acme, {
          kind: "git",
          provider: "github",
          externalAccountId: installationIdFor(),
        }),
      ),
    );
    expect(error).toEqual({ code: "23505", constraint: "integrations_tenant_id_kind_key" });
  });

  it("a mesma instalação do GitHub não roteia para dois tenants", async () => {
    const tenant = await seedTenant("initech");
    await asTenant(
      app,
      tenant.tenantId,
      (tx) => tx`delete from integrations where id = ${tenant.integrationId}`,
    );
    const error = await pgError(
      asTenant(app, tenant.tenantId, (tx) =>
        insertIntegration(tx, tenant, {
          kind: "git",
          provider: "github",
          externalAccountId: acme.installationId,
        }),
      ),
    );
    expect(error).toEqual({ code: "23505", constraint: "integrations_github_installation_key" });
  });

  it("instalação desconectada em outro tenant libera a instalação", async () => {
    const old = await seedTenant("umbrella");
    await asTenant(
      app,
      old.tenantId,
      (tx) => tx`update integrations set status = 'disconnected' where id = ${old.integrationId}`,
    );
    const tenant = await seedTenant("hooli");
    await asTenant(app, tenant.tenantId, async (tx) => {
      await tx`delete from integrations where id = ${tenant.integrationId}`;
      await insertIntegration(tx, tenant, {
        kind: "git",
        provider: "github",
        externalAccountId: old.installationId,
      });
    });
    const rows = await asTenant(
      app,
      tenant.tenantId,
      (tx) => tx`select 1 from integrations where external_account_id = ${old.installationId}`,
    );
    expect(rows).toHaveLength(1);
  });

  it("o mesmo site do Jira pode estar em dois tenants (o webhook leva o integrationId)", async () => {
    const cloudId = randomUUID();
    await asTenant(app, acme.tenantId, (tx) =>
      insertIntegration(tx, acme, {
        kind: "issue_tracker",
        provider: "jira",
        externalAccountId: cloudId,
      }),
    );
    await asTenant(app, globex.tenantId, (tx) =>
      insertIntegration(tx, globex, {
        kind: "issue_tracker",
        provider: "jira",
        externalAccountId: cloudId,
      }),
    );
  });

  it("connected_by de outro tenant é recusado (FK composta)", async () => {
    const tenant = await seedTenant("stark");
    const error = await pgError(
      asTenant(app, tenant.tenantId, (tx) =>
        insertIntegration(
          tx,
          { tenantId: tenant.tenantId, userId: acme.userId },
          {
            kind: "issue_tracker",
            provider: "jira",
            externalAccountId: randomUUID(),
          },
        ),
      ),
    );
    expect(error).toEqual({ code: "23503", constraint: "integrations_connected_by_fk" });
  });

  it("webhook_external_ids nasce vazio e credenciais podem ser nulas (GitHub)", async () => {
    const [row] = await asTenant(
      app,
      acme.tenantId,
      (tx) =>
        tx`select webhook_external_ids, encrypted_credentials from integrations where id = ${acme.integrationId}`,
    );
    expect(row).toEqual({ webhook_external_ids: [], encrypted_credentials: null });
  });
});

describe("status_mappings: restrições", () => {
  const insertMapping = (
    tx: TransactionSql,
    f: Fixture,
    values: {
      projectId?: string | null;
      state: string;
      externalStatus?: string | null;
      labels?: string[];
    },
  ) => tx`
    insert into status_mappings (id, tenant_id, project_id, state, external_status, labels)
    values (${randomUUID()}, ${f.tenantId}, ${values.projectId ?? null}, ${values.state},
            ${values.externalStatus ?? null}, ${values.labels ?? []})`;

  it("exige status ou ao menos uma label", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) => insertMapping(tx, acme, { state: "quality_check" })),
    );
    expect(error).toEqual({ code: "23514", constraint: "status_mappings_status_or_label" });
  });

  it("um padrão do tenant por estado", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertMapping(tx, acme, { state: "spec_review", labels: ["outra"] }),
      ),
    );
    expect(error).toEqual({ code: "23505", constraint: "status_mappings_scope_state_key" });
  });

  it("projeto pode sobrepor o padrão, mas uma vez por estado", async () => {
    await asTenant(app, acme.tenantId, (tx) =>
      insertMapping(tx, acme, {
        projectId: acme.projectId,
        state: "spec_review",
        externalStatus: "10002",
      }),
    );
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertMapping(tx, acme, {
          projectId: acme.projectId,
          state: "spec_review",
          externalStatus: "10003",
        }),
      ),
    );
    expect(error).toEqual({ code: "23505", constraint: "status_mappings_scope_state_key" });
  });

  it("projeto de outro tenant é recusado (FK composta)", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertMapping(tx, acme, {
          projectId: globex.projectId,
          state: "ready",
          labels: ["ip:ready"],
        }),
      ),
    );
    expect(error).toEqual({ code: "23503", constraint: "status_mappings_project_fk" });
  });
});
