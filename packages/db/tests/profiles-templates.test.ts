// Perfis e templates de tarefa no banco (feature 004; contracts/modelo-de-dados.md).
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

type Fixture = { tenantId: string; userId: string; projectId: string; otherProjectId: string };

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

const FIELDS = [{ key: "passos", label: "Passos para reproduzir", required: true }];

function insertTemplate(
  tx: TransactionSql,
  values: {
    tenantId: string;
    createdBy: string;
    projectId?: string | null;
    issueType?: string;
  },
) {
  return tx`
    insert into issue_templates (id, tenant_id, project_id, issue_type, fields, version, created_by)
    values (${randomUUID()}, ${values.tenantId}, ${values.projectId ?? null},
            ${values.issueType ?? "bug"}, ${tx.json(FIELDS)}, 1, ${values.createdBy})
    returning id`;
}

async function seedTenant(label: string): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const f = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    projectId: randomUUID(),
    otherProjectId: randomUUID(),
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
      values (${f.userId}, ${f.tenantId}, ${`user_${suffix}`}, ${`po@${label}.com`}, 'PO')`;
    await tx`insert into projects (id, tenant_id, name) values (${f.projectId}, ${f.tenantId}, 'Pagamentos')`;
    await tx`insert into projects (id, tenant_id, name) values (${f.otherProjectId}, ${f.tenantId}, 'Checkout')`;
  });
  return f;
}

let acme: Fixture;
let globex: Fixture;

beforeAll(async () => {
  acme = await seedTenant("acme");
  globex = await seedTenant("globex");
});

describe("company_profiles", () => {
  it("nasce com listas vazias e textos nulos", async () => {
    const [row] = await asTenant(
      app,
      acme.tenantId,
      (tx) =>
        tx`insert into company_profiles (id, tenant_id) values (${randomUUID()}, ${acme.tenantId})
         returning company_description, domain_glossary, definition_of_ready, definition_of_done, pr_standard`,
    );
    expect(row).toEqual({
      company_description: null,
      domain_glossary: [],
      definition_of_ready: [],
      definition_of_done: [],
      pr_standard: null,
    });
  });

  it("um perfil por tenant", async () => {
    const error = await pgError(
      asTenant(
        app,
        acme.tenantId,
        (tx) =>
          tx`insert into company_profiles (id, tenant_id) values (${randomUUID()}, ${acme.tenantId})`,
      ),
    );
    expect(error).toEqual({ code: "23505", constraint: "company_profiles_tenant_id_key" });
  });

  it("não grava perfil com o tenant_id de outro tenant (RLS)", async () => {
    const error = await pgError(
      asTenant(
        app,
        acme.tenantId,
        (tx) =>
          tx`insert into company_profiles (id, tenant_id) values (${randomUUID()}, ${globex.tenantId})`,
      ),
    );
    expect(error.code).toBe("42501");
  });
});

describe("project_profiles", () => {
  it("um perfil por projeto", async () => {
    await asTenant(
      app,
      acme.tenantId,
      (tx) =>
        tx`insert into project_profiles (id, tenant_id, project_id, test_command)
         values (${randomUUID()}, ${acme.tenantId}, ${acme.projectId}, 'pnpm test')`,
    );
    const error = await pgError(
      asTenant(
        app,
        acme.tenantId,
        (tx) =>
          tx`insert into project_profiles (id, tenant_id, project_id)
           values (${randomUUID()}, ${acme.tenantId}, ${acme.projectId})`,
      ),
    );
    expect(error).toEqual({
      code: "23505",
      constraint: "project_profiles_tenant_id_project_id_key",
    });
  });

  it("não aponta para projeto de outro tenant (FK composta)", async () => {
    const error = await pgError(
      asTenant(
        app,
        acme.tenantId,
        (tx) =>
          tx`insert into project_profiles (id, tenant_id, project_id)
           values (${randomUUID()}, ${acme.tenantId}, ${globex.projectId})`,
      ),
    );
    expect(error).toEqual({ code: "23503", constraint: "project_profiles_project_fk" });
  });

  it("outro tenant não lê nem altera o perfil", async () => {
    const rows = await asTenant(app, globex.tenantId, (tx) => tx`select id from project_profiles`);
    expect(rows).toHaveLength(0);
    const updated = await asTenant(
      app,
      globex.tenantId,
      (tx) =>
        tx`update project_profiles set stack = 'x' where project_id = ${acme.projectId} returning id`,
    );
    expect(updated).toHaveLength(0);
  });
});

describe("issue_templates", () => {
  it("um template por tipo no padrão do tenant", async () => {
    await asTenant(app, acme.tenantId, (tx) =>
      insertTemplate(tx, { tenantId: acme.tenantId, createdBy: acme.userId }),
    );
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertTemplate(tx, { tenantId: acme.tenantId, createdBy: acme.userId }),
      ),
    );
    expect(error).toEqual({ code: "23505", constraint: "issue_templates_scope_type_key" });
  });

  it("um template por tipo em cada projeto; tenant e projetos convivem", async () => {
    await asTenant(app, acme.tenantId, async (tx) => {
      await insertTemplate(tx, {
        tenantId: acme.tenantId,
        createdBy: acme.userId,
        projectId: acme.projectId,
      });
      await insertTemplate(tx, {
        tenantId: acme.tenantId,
        createdBy: acme.userId,
        projectId: acme.otherProjectId,
      });
      await insertTemplate(tx, {
        tenantId: acme.tenantId,
        createdBy: acme.userId,
        issueType: "feature",
      });
    });
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertTemplate(tx, {
          tenantId: acme.tenantId,
          createdBy: acme.userId,
          projectId: acme.projectId,
        }),
      ),
    );
    expect(error).toEqual({ code: "23505", constraint: "issue_templates_scope_type_key" });
  });

  it("o mesmo tipo em tenants diferentes não colide", async () => {
    const rows = await asTenant(app, globex.tenantId, (tx) =>
      insertTemplate(tx, { tenantId: globex.tenantId, createdBy: globex.userId }),
    );
    expect(rows).toHaveLength(1);
  });

  it("tipo fora do enum é recusado", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertTemplate(tx, { tenantId: acme.tenantId, createdBy: acme.userId, issueType: "epic" }),
      ),
    );
    expect(error.code).toBe("22P02");
  });

  it("não aponta para projeto nem para usuário de outro tenant (FK composta)", async () => {
    const project = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertTemplate(tx, {
          tenantId: acme.tenantId,
          createdBy: acme.userId,
          projectId: globex.projectId,
          issueType: "chore",
        }),
      ),
    );
    expect(project).toEqual({ code: "23503", constraint: "issue_templates_project_fk" });
    const user = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertTemplate(tx, {
          tenantId: acme.tenantId,
          createdBy: globex.userId,
          issueType: "chore",
        }),
      ),
    );
    expect(user).toEqual({ code: "23503", constraint: "issue_templates_created_by_fk" });
  });

  it("outro tenant não lê, altera nem apaga os templates", async () => {
    const seen = await asTenant(
      app,
      globex.tenantId,
      (tx) => tx`select id from issue_templates where tenant_id = ${acme.tenantId}`,
    );
    expect(seen).toHaveLength(0);
    const updated = await asTenant(
      app,
      globex.tenantId,
      (tx) =>
        tx`update issue_templates set version = 99 where tenant_id = ${acme.tenantId} returning id`,
    );
    expect(updated).toHaveLength(0);
    const deleted = await asTenant(
      app,
      globex.tenantId,
      (tx) => tx`delete from issue_templates where tenant_id = ${acme.tenantId} returning id`,
    );
    expect(deleted).toHaveLength(0);
  });

  it("sem app.tenant_id, zero linhas nas três tabelas", async () => {
    for (const table of ["company_profiles", "project_profiles", "issue_templates"]) {
      const rows = await app`select 1 from ${app(table)}`;
      expect(rows, table).toHaveLength(0);
    }
  });
});

// Adendo de 2026-12-06: perfil próprio do repositório.
describe("repository_profiles", () => {
  async function repository(f: Fixture, name: string) {
    const id = randomUUID();
    await asTenant(
      app,
      f.tenantId,
      (tx) =>
        tx`insert into repositories (id, tenant_id, project_id, provider, external_id, full_name, default_branch)
         values (${id}, ${f.tenantId}, ${f.projectId}, 'github', ${randomUUID()}, ${`acme/${name}-${id.slice(0, 8)}`}, 'main')`,
    );
    return id;
  }

  const insertProfile = (tx: TransactionSql, tenantId: string, repositoryId: string) =>
    tx`insert into repository_profiles (id, tenant_id, repository_id, stack, test_command)
       values (${randomUUID()}, ${tenantId}, ${repositoryId}, 'Next.js', 'pnpm test') returning id`;

  it("um perfil por repositório", async () => {
    const repo = await repository(acme, "web");
    await asTenant(app, acme.tenantId, (tx) => insertProfile(tx, acme.tenantId, repo));
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) => insertProfile(tx, acme.tenantId, repo)),
    );
    expect(error).toEqual({
      code: "23505",
      constraint: "repository_profiles_tenant_id_repository_id_key",
    });
  });

  it("não aponta para repositório de outro tenant (FK composta)", async () => {
    const other = await repository(globex, "api");
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) => insertProfile(tx, acme.tenantId, other)),
    );
    expect(error).toEqual({ code: "23503", constraint: "repository_profiles_repository_fk" });
  });

  it("apagar o repositório apaga o perfil próprio", async () => {
    const repo = await repository(acme, "legacy");
    await asTenant(app, acme.tenantId, (tx) => insertProfile(tx, acme.tenantId, repo));
    const left = await asTenant(app, acme.tenantId, async (tx) => {
      await tx`delete from repositories where id = ${repo}`;
      return tx`select id from repository_profiles where repository_id = ${repo}`;
    });
    expect(left).toHaveLength(0);
  });

  it("outro tenant não lê, altera nem apaga; sem app.tenant_id, zero linhas", async () => {
    const repo = await repository(acme, "checkout");
    await asTenant(app, acme.tenantId, (tx) => insertProfile(tx, acme.tenantId, repo));
    const result = await asTenant(app, globex.tenantId, async (tx) => {
      const seen = await tx`select id from repository_profiles where repository_id = ${repo}`;
      const updated =
        await tx`update repository_profiles set stack = 'x' where repository_id = ${repo} returning id`;
      const deleted =
        await tx`delete from repository_profiles where repository_id = ${repo} returning id`;
      return [seen.length, updated.length, deleted.length];
    });
    expect(result).toEqual([0, 0, 0]);
    expect(await app`select 1 from repository_profiles`).toHaveLength(0);
  });
});
