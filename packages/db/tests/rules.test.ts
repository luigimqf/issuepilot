// Regras, versões, achados de consistência e consumo de IA no banco (feature 005; contracts/modelo-de-dados.md).
// Roda contra Postgres real com os papéis app_user e migrator. Cada execução cria tenants novos.
import { randomUUID } from "node:crypto";
import postgres, { type Sql, type TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

const app = postgres(requiredEnv("DATABASE_URL"), { max: 1, onnotice: () => {} });
const migrator = postgres(requiredEnv("DATABASE_MIGRATOR_URL"), { max: 1, onnotice: () => {} });

afterAll(async () => {
  await Promise.all([app.end(), migrator.end()]);
});

type Fixture = { tenantId: string; userId: string; projectId: string };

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

async function seedTenant(label: string): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const f = { tenantId: randomUUID(), userId: randomUUID(), projectId: randomUUID() };
  await app.begin(async (tx) => {
    await tx`set local role platform_admin`;
    await tx`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${f.tenantId}, ${label}, ${`${label}-${suffix}`}, ${`org_${label}_${suffix}`})`;
  });
  await asTenant(app, f.tenantId, async (tx) => {
    await tx`
      insert into users (id, tenant_id, workos_user_id, email, name)
      values (${f.userId}, ${f.tenantId}, ${`user_${suffix}`}, ${`lead@${label}.com`}, 'Tech Lead')`;
    await tx`insert into projects (id, tenant_id, name) values (${f.projectId}, ${f.tenantId}, 'Pagamentos')`;
  });
  return f;
}

function insertRule(
  tx: TransactionSql,
  values: {
    tenantId: string;
    id?: string;
    scopeType?: string;
    scopeId?: string | null;
    status?: string;
    approvedBy?: string | null;
  },
) {
  return tx`
    insert into rules (id, tenant_id, scope_type, scope_id, status, current_version, approved_by)
    values (${values.id ?? randomUUID()}, ${values.tenantId}, ${values.scopeType ?? "tenant"},
            ${values.scopeId ?? null}, ${values.status ?? "active"}, 1, ${values.approvedBy ?? null})
    returning id::text, current_version, consistency_checked_version, source_document_version_id`;
}

function insertVersion(
  tx: TransactionSql,
  values: {
    tenantId: string;
    ruleId: string;
    version?: number;
    id?: string;
    createdBy?: string | null;
  },
) {
  return tx`
    insert into rule_versions (id, tenant_id, rule_id, version, title, description, category, severity, created_by)
    values (${values.id ?? randomUUID()}, ${values.tenantId}, ${values.ruleId}, ${values.version ?? 1},
            'Nunca registrar dados pessoais em logs', 'Sem CPF.', 'compliance', 'blocker',
            ${values.createdBy ?? null})
    returning id::text`;
}

function insertFinding(
  tx: TransactionSql,
  values: { tenantId: string; versionIds: string[]; resolved?: boolean },
) {
  return tx`
    insert into consistency_findings (id, tenant_id, kind, rule_version_ids, explanation, resolved_at)
    values (${randomUUID()}, ${values.tenantId}, 'rule_rule', ${values.versionIds}::uuid[], 'As duas se contradizem.',
            ${values.resolved ? new Date() : null})
    returning id::text`;
}

let acme: Fixture;
let globex: Fixture;

beforeAll(async () => {
  acme = await seedTenant("acme");
  globex = await seedTenant("globex");
});

describe("rules", () => {
  it("nasce na versão 1, sem versão conferida e sem documento de origem", async () => {
    const [row] = await asTenant(app, acme.tenantId, (tx) =>
      insertRule(tx, { tenantId: acme.tenantId }),
    );
    expect(row).toMatchObject({
      current_version: 1,
      consistency_checked_version: null,
      source_document_version_id: null,
    });
  });

  it("escopo tenant não leva scope_id", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertRule(tx, { tenantId: acme.tenantId, scopeType: "tenant", scopeId: acme.projectId }),
      ),
    );
    expect(error).toEqual({ code: "23514", constraint: "rules_scope_check" });
  });

  it.each(["project", "repository"])("escopo %s exige scope_id", async (scopeType) => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) => insertRule(tx, { tenantId: acme.tenantId, scopeType })),
    );
    expect(error).toEqual({ code: "23514", constraint: "rules_scope_check" });
  });

  it("escopo de projeto e de repositório com scope_id são aceitos (sem FK no escopo)", async () => {
    await asTenant(app, acme.tenantId, async (tx) => {
      await insertRule(tx, {
        tenantId: acme.tenantId,
        scopeType: "project",
        scopeId: acme.projectId,
      });
      // O repositório pode já ter sido desvinculado: a regra fica com o id antigo.
      await insertRule(tx, {
        tenantId: acme.tenantId,
        scopeType: "repository",
        scopeId: randomUUID(),
      });
    });
  });

  it("aprovador de outro tenant é recusado (FK composta)", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertRule(tx, { tenantId: acme.tenantId, approvedBy: globex.userId }),
      ),
    );
    expect(error.code).toBe("23503");
  });
});

describe("rule_versions", () => {
  it("versão única por regra", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, async (tx) => {
        const [rule] = await insertRule(tx, { tenantId: acme.tenantId });
        await insertVersion(tx, {
          tenantId: acme.tenantId,
          ruleId: rule!.id as string,
          version: 1,
        });
        await insertVersion(tx, {
          tenantId: acme.tenantId,
          ruleId: rule!.id as string,
          version: 1,
        });
      }),
    );
    expect(error).toEqual({ code: "23505", constraint: "rule_versions_rule_version_key" });
  });

  it("regra e autor de outro tenant são recusados (FKs compostas)", async () => {
    const globexRuleId = randomUUID();
    await asTenant(app, globex.tenantId, (tx) =>
      insertRule(tx, { tenantId: globex.tenantId, id: globexRuleId }),
    );
    const otherRule = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertVersion(tx, { tenantId: acme.tenantId, ruleId: globexRuleId }),
      ),
    );
    expect(otherRule.code).toBe("23503");

    const otherAuthor = await pgError(
      asTenant(app, acme.tenantId, async (tx) => {
        const [rule] = await insertRule(tx, { tenantId: acme.tenantId });
        await insertVersion(tx, {
          tenantId: acme.tenantId,
          ruleId: rule!.id as string,
          createdBy: globex.userId,
        });
      }),
    );
    expect(otherAuthor.code).toBe("23503");
  });

  it("somente inserção: app_user sem UPDATE/DELETE e trigger até para o dono", async () => {
    const versionId = randomUUID();
    await asTenant(app, acme.tenantId, async (tx) => {
      const [rule] = await insertRule(tx, { tenantId: acme.tenantId });
      await insertVersion(tx, {
        tenantId: acme.tenantId,
        ruleId: rule!.id as string,
        id: versionId,
      });
    });
    const asApp = (fn: (tx: TransactionSql) => Promise<unknown>) =>
      asTenant(app, acme.tenantId, fn);
    const asOwner = (fn: (tx: TransactionSql) => Promise<unknown>) =>
      asTenant(migrator, acme.tenantId, fn);
    await expect(
      asApp((tx) => tx`update rule_versions set title = 'x' where id = ${versionId}`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asApp((tx) => tx`delete from rule_versions where id = ${versionId}`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asOwner((tx) => tx`update rule_versions set title = 'x' where id = ${versionId}`),
    ).rejects.toThrow(/append-only/);
    await expect(
      asOwner((tx) => tx`delete from rule_versions where id = ${versionId}`),
    ).rejects.toThrow(/append-only/);
  });
});

describe("consistency_findings", () => {
  it("um achado aberto por par; o mesmo par resolvido pode ser gravado de novo", async () => {
    const pair = [randomUUID(), randomUUID()].sort();
    await asTenant(app, acme.tenantId, (tx) =>
      insertFinding(tx, { tenantId: acme.tenantId, versionIds: pair }),
    );
    const repeated = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertFinding(tx, { tenantId: acme.tenantId, versionIds: pair }),
      ),
    );
    expect(repeated).toEqual({ code: "23505", constraint: "consistency_findings_open_key" });

    await asTenant(app, acme.tenantId, async (tx) => {
      await tx`update consistency_findings set resolved_at = now()
               where rule_version_ids = ${pair}::uuid[] and resolved_at is null`;
      await insertFinding(tx, { tenantId: acme.tenantId, versionIds: pair });
    });
  });

  it("o mesmo par em outro tenant não conflita", async () => {
    const pair = [randomUUID(), randomUUID()].sort();
    await asTenant(app, acme.tenantId, (tx) =>
      insertFinding(tx, { tenantId: acme.tenantId, versionIds: pair }),
    );
    await asTenant(app, globex.tenantId, (tx) =>
      insertFinding(tx, { tenantId: globex.tenantId, versionIds: pair }),
    );
  });
});

describe("ai_usage_records", () => {
  it("somente inserção: app_user sem UPDATE/DELETE e trigger até para o dono", async () => {
    const id = randomUUID();
    await asTenant(
      app,
      acme.tenantId,
      (tx) => tx`
        insert into ai_usage_records (id, tenant_id, operation, provider, model, input_tokens, output_tokens)
        values (${id}, ${acme.tenantId}, 'consistency_check', 'anthropic', 'modelo', 120, 30)`,
    );
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`update ai_usage_records set model = 'x' where id = ${id}`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asTenant(app, acme.tenantId, (tx) => tx`delete from ai_usage_records where id = ${id}`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asTenant(migrator, acme.tenantId, (tx) => tx`delete from ai_usage_records where id = ${id}`),
    ).rejects.toThrow(/append-only/);
  });

  it("operação fora do enum é recusada", async () => {
    const error = await pgError(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`
          insert into ai_usage_records (id, tenant_id, operation, provider, model, input_tokens, output_tokens)
          values (${randomUUID()}, ${acme.tenantId}, 'chat', 'anthropic', 'modelo', 1, 1)`,
      ),
    );
    expect(error.code).toBe("22P02");
  });
});
