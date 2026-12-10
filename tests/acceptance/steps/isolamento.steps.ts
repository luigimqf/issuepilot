// RF-001 — Isolamento multi-tenant.
import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { aiUsageRepo, consistencyFindingsRepo, knowledgeRepo, rulesRepo } from "@issue-pilot/db";
import { Given, Then, When, type World } from "./fixtures.js";

Given(
  "os tenants {string} e {string}, cada um com um projeto e um usuário Tenant Admin",
  async ({ world }, first: string, second: string) => {
    for (const name of [first, second]) {
      const tenant = await world.createTenant(name, { projects: [`Projeto ${name}`] });
      await seedRepositoryAndDelivery(world, tenant.id, Object.values(tenant.projects)[0]!);
      await seedProfilesAndTemplate(
        world,
        tenant.id,
        Object.values(tenant.projects)[0]!,
        tenant.people.admin!.id!,
      );
      await seedRulesAndFindings(world, tenant.id, tenant.people.admin!.id!);
      await seedKnowledge(world, tenant.id, tenant.people.admin!.id!);
      await seedCliToken(world, tenant.id, tenant.people.admin!.id!);
      // Uma linha em `issues` por tenant (feature 009).
      await world.seedIssue(tenant, Object.values(tenant.projects)[0]!, "PAG-1", "ready");
    }
  },
);

/** Uma linha em `cli_tokens` por tenant (feature 007). */
async function seedCliToken(world: World, tenantId: string, userId: string) {
  await world.sql.begin(async (tx) => {
    await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    await tx`insert into cli_tokens (id, tenant_id, user_id, token_hash, label, expires_at)
      values (${randomUUID()}, ${tenantId}, ${userId}, sha256(${randomUUID()}::bytea), 'notebook',
        now() + interval '90 days')`;
  });
}

/** Uma linha em `repositories`, `repository_profiles` e `webhook_deliveries` por tenant, para o esquema de RLS. */
async function seedRepositoryAndDelivery(world: World, tenantId: string, projectId: string) {
  const suffix = randomUUID();
  const repositoryId = randomUUID();
  await world.sql.begin(async (tx) => {
    await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    await tx`insert into repositories (id, tenant_id, project_id, provider, external_id, full_name, default_branch)
      values (${repositoryId}, ${tenantId}, ${projectId}, 'github', ${suffix}, ${`acme/${suffix}`}, 'main')`;
    // Perfil próprio do repositório (feature 004).
    await tx`insert into repository_profiles (id, tenant_id, repository_id)
      values (${randomUUID()}, ${tenantId}, ${repositoryId})`;
    await tx`insert into webhook_deliveries (id, tenant_id, provider, delivery_id, event_type, status)
      values (${randomUUID()}, ${tenantId}, 'github', ${suffix}, 'push', 'processed')`;
  });
}

/** Uma linha em `company_profiles`, `project_profiles` e `issue_templates` por tenant (feature 004). */
async function seedProfilesAndTemplate(
  world: World,
  tenantId: string,
  projectId: string,
  userId: string,
) {
  await world.sql.begin(async (tx) => {
    await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    await tx`insert into company_profiles (id, tenant_id) values (${randomUUID()}, ${tenantId})`;
    await tx`insert into project_profiles (id, tenant_id, project_id)
      values (${randomUUID()}, ${tenantId}, ${projectId})`;
    await tx`insert into issue_templates (id, tenant_id, issue_type, fields, version, created_by)
      values (${randomUUID()}, ${tenantId}, 'bug',
        ${tx.json([{ key: "passos", label: "Passos", required: true }])}, 1, ${userId})`;
  });
}

/**
 * Duas regras, um achado de consistência entre elas e um registro de consumo de IA por tenant (feature 005):
 * linhas em `rules`, `rule_versions`, `consistency_findings` e `ai_usage_records`.
 */
async function seedRulesAndFindings(world: World, tenantId: string, userId: string) {
  await world.db.withTenant(tenantId, async (tx) => {
    const versionIds: string[] = [];
    for (const title of ["Logs com CPF", "Sem dados pessoais em logs"]) {
      const rule = await rulesRepo.insertRule(tx, {
        id: randomUUID(),
        versionId: randomUUID(),
        tenantId,
        scopeType: "tenant",
        scopeId: null,
        title,
        description: `Descrição de ${title}.`,
        category: "compliance",
        severity: "blocker",
        createdBy: userId,
      });
      versionIds.push(rule.currentVersionId);
    }
    await consistencyFindingsRepo.insertFinding(tx, {
      id: randomUUID(),
      tenantId,
      kind: "rule_rule",
      ruleVersionIds: versionIds,
      explanation: "Uma exige o CPF nos logs e a outra proíbe.",
    });
    await aiUsageRepo.insertAiUsage(tx, {
      id: randomUUID(),
      tenantId,
      operation: "consistency_check",
      provider: "fake",
      model: "fake",
      inputTokens: 10,
      outputTokens: 5,
    });
  });
}

/**
 * Um documento com uma versão indexada e um trecho por tenant (feature 006): linhas em
 * `knowledge_documents`, `knowledge_document_versions` e `knowledge_chunks`.
 */
async function seedKnowledge(world: World, tenantId: string, userId: string) {
  await world.db.withTenant(tenantId, async (tx) => {
    const document = await knowledgeRepo.insertDocument(tx, {
      id: randomUUID(),
      versionId: randomUUID(),
      tenantId,
      title: "politica-lgpd.pdf",
      docType: "compliance",
      scopeType: "tenant",
      scopeId: null,
      uploadedBy: userId,
      file: {
        fileName: "politica-lgpd.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1450,
        sha256: "a".repeat(64),
      },
    });
    const versionId = document.versions[0]!.id;
    await knowledgeRepo.claimVersionForIngestion(tx, versionId, new Date(0));
    const embedding = new Array<number>(1024).fill(0);
    embedding[0] = 1;
    await knowledgeRepo.markVersionIndexed(tx, versionId, [
      {
        id: randomUUID(),
        ordinal: 0,
        heading: null,
        content: "Nenhum sistema pode logar CPF.",
        embedding,
      },
    ]);
  });
}

Given("que estou autenticado como Tenant Admin de {string}", async ({ world }, name: string) => {
  world.meTenant = world.tenants[name]!;
  world.me = world.meTenant.people.admin!;
});

When("listo os usuários", async ({ world }) => {
  await world.call("GET", "/users", { token: world.me!.token });
});

Then("vejo apenas os usuários de {string}", async ({ world }, name: string) => {
  const tenant = world.tenants[name]!;
  expect(world.last?.status).toBe(200);
  const { data } = world.last!.body as { data: Array<{ id: string; email: string }> };
  expect(data.map((u) => u.id)).toContain(tenant.people.admin!.id);
  for (const user of data) expect(user.email.endsWith(`@${tenant.slug}.test`)).toBe(true);
});

When(/^faço PATCH \/users\/\{id\} de um usuário de "([^"]*)"$/, async ({ world }, name: string) => {
  const other = world.tenants[name]!.people.admin!;
  await world.call("PATCH", `/users/${other.id}`, {
    token: world.me!.token,
    body: { status: "active" },
  });
});

Then("recebo {int} com code {string}", async ({ world }, status: number, code: string) => {
  expect(world.last?.status).toBe(status);
  expect(world.last?.body).toMatchObject({ code });
});

// Projetos (API da feature 003).
When("listo os projetos", async ({ world }) => {
  await world.call("GET", "/projects", { token: world.me!.token });
});

Then("vejo apenas o projeto de {string}", async ({ world }, name: string) => {
  expect(world.last?.status).toBe(200);
  const { data } = world.last!.body as { data: Array<{ id: string }> };
  expect(data.map((p) => p.id)).toEqual(Object.values(world.tenants[name]!.projects));
});

When("peço o projeto de {string} pelo id", async ({ world }, name: string) => {
  const [projectId] = Object.values(world.tenants[name]!.projects);
  await world.call("GET", `/projects/${projectId}`, { token: world.me!.token });
});

Given(
  "uma conexão com o papel {string} sem {string} definido",
  async ({ world }, role: string, setting: string) => {
    const [row] = await world.sql`select current_user as role`;
    expect(row?.role).toBe(role);
    expect(setting).toBe("app.tenant_id");
    world.data.tenantId = undefined;
  },
);

Given(
  "uma conexão com o papel {string} e {string} de {string}",
  async ({ world }, role: string, setting: string, name: string) => {
    const [row] = await world.sql`select current_user as role`;
    expect(row?.role).toBe(role);
    expect(setting).toBe("app.tenant_id");
    world.data.tenantId = world.tenants[name]!.id;
  },
);

When("ela consulta a tabela {string}", async ({ world }, table: string) => {
  const tenantId = world.data.tenantId as string | undefined;
  const rows = await world.sql.begin(async (tx) => {
    if (tenantId) await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    return tx`select tenant_id::text from ${tx(table)}`;
  });
  world.rows = [...rows] as Array<Record<string, unknown>>;
});

Then("nenhuma linha é retornada", async ({ world }) => {
  expect(world.rows).toHaveLength(0);
});

Then("só linhas com o tenant_id de {string} são retornadas", async ({ world }, name: string) => {
  const tenantId = world.tenants[name]!.id;
  expect(world.rows!.length).toBeGreaterThan(0);
  expect(new Set(world.rows!.map((r) => r.tenant_id))).toEqual(new Set([tenantId]));
});

Given(
  "um evento gravado em {string} de {string}",
  async ({ world }, table: string, name: string) => {
    const tenantId = world.tenants[name]!.id;
    const [event] = await world.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
      return tx`select id from ${tx(table)} order by id limit 1`;
    });
    expect(event).toBeDefined();
    world.data.event = { table, tenantId, id: event!.id };
  },
);

When("o papel {string} tenta alterá-lo ou apagá-lo", async ({ world }, role: string) => {
  const { table, tenantId, id } = world.data.event as {
    table: string;
    tenantId: string;
    id: string;
  };
  const attempt = (statement: "update" | "delete") =>
    world.sql
      .begin(async (tx) => {
        const [row] = await tx`select current_user as role`;
        expect(row?.role).toBe(role);
        await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
        if (statement === "update") {
          await tx`update ${tx(table)} set event_type = 'adulterado' where id = ${id}`;
        } else {
          await tx`delete from ${tx(table)} where id = ${id}`;
        }
        return null;
      })
      .catch((error: unknown) => error);
  world.data.errors = [await attempt("update"), await attempt("delete")];
});

Then("o banco recusa a operação", async ({ world }) => {
  const errors = world.data.errors as unknown[];
  expect(errors).toHaveLength(2);
  for (const error of errors)
    expect(String((error as Error)?.message)).toMatch(/permission denied/);
});
