// Repositórios da feature 004 (perfis e templates de tarefa) contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  companyProfilesRepo,
  createDbClient,
  identityRepo,
  issueTemplatesRepo,
  projectProfilesRepo,
  projectsRepo,
  repositoriesRepo,
  repositoryProfilesRepo,
  type DbClient,
} from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;

type Tenant = { tenantId: string; userId: string };

async function createTenant(): Promise<Tenant> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const slug = `t-${tenantId.slice(0, 8)}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${tenantId}, ${`Tenant ${slug}`}, ${slug}, ${`org_${tenantId}`})`),
  );
  await client.withTenant(tenantId, (tx) =>
    identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${tenantId}`,
      email: `po-${tenantId.slice(0, 8)}@exemplo.com`,
      name: "PO",
    }),
  );
  return { tenantId, userId };
}

async function project(t: Tenant, name: string) {
  const id = randomUUID();
  await client.withTenant(t.tenantId, (tx) =>
    projectsRepo.insertProject(tx, { id, tenantId: t.tenantId, name }),
  );
  return id;
}

const FIELDS = [
  { key: "passos", label: "Passos para reproduzir", required: true, help: null, example: null },
];

const EMPTY_PROJECT_PROFILE = {
  stack: null,
  testCommand: null,
  lintCommand: null,
  typecheckCommand: null,
  buildCommand: null,
  branchConvention: null,
  commitConvention: null,
  prConvention: null,
};

beforeAll(() => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 2 });
});

afterAll(async () => {
  await client.close();
});

describe("companyProfilesRepo", () => {
  it("sem linha devolve nulo; o upsert cria e depois substitui, sem segunda linha", async () => {
    const t = await createTenant();
    expect(
      await client.withTenant(t.tenantId, (tx) => companyProfilesRepo.findCompanyProfile(tx)),
    ).toBeNull();

    const created = await client.withTenant(t.tenantId, (tx) =>
      companyProfilesRepo.upsertCompanyProfile(tx, {
        id: randomUUID(),
        tenantId: t.tenantId,
        companyDescription: "Fintech de repasses",
        domainGlossary: [{ term: "Repasse", definition: "Transferência ao lojista" }],
        definitionOfReady: [],
        definitionOfDone: [{ criterion: "Documentação atualizada" }],
        prStandard: null,
      }),
    );
    expect(created.domainGlossary).toEqual([
      { term: "Repasse", definition: "Transferência ao lojista" },
    ]);

    const replaced = await client.withTenant(t.tenantId, (tx) =>
      companyProfilesRepo.upsertCompanyProfile(tx, {
        id: randomUUID(),
        tenantId: t.tenantId,
        companyDescription: null,
        domainGlossary: [],
        definitionOfReady: [{ criterion: "Tem critérios de aceite" }],
        definitionOfDone: [],
        prStandard: "Título no imperativo",
      }),
    );
    expect(replaced.id).toBe(created.id);
    expect(replaced.companyDescription).toBeNull();
    expect(replaced.domainGlossary).toEqual([]);
    expect(replaced.definitionOfDone).toEqual([]);
    expect(replaced.prStandard).toBe("Título no imperativo");
    expect(replaced.updatedAt.getTime()).toBeGreaterThanOrEqual(created.updatedAt.getTime());

    const rows = await client.withTenant(t.tenantId, (tx) =>
      tx.execute(rawSql`select count(*)::int as total from company_profiles`),
    );
    expect(rows[0]?.total).toBe(1);
  });

  it("um tenant não enxerga o perfil do outro", async () => {
    const [a, b] = [await createTenant(), await createTenant()];
    await client.withTenant(a.tenantId, (tx) =>
      companyProfilesRepo.upsertCompanyProfile(tx, {
        id: randomUUID(),
        tenantId: a.tenantId,
        companyDescription: "Só de A",
        domainGlossary: [],
        definitionOfReady: [],
        definitionOfDone: [],
        prStandard: null,
      }),
    );
    expect(
      await client.withTenant(b.tenantId, (tx) => companyProfilesRepo.findCompanyProfile(tx)),
    ).toBeNull();
  });
});

describe("projectProfilesRepo", () => {
  it("sem linha devolve nulo; o upsert cria e depois substitui, um por projeto", async () => {
    const t = await createTenant();
    const [payments, checkout] = [await project(t, "Pagamentos"), await project(t, "Checkout")];
    expect(
      await client.withTenant(t.tenantId, (tx) =>
        projectProfilesRepo.findProjectProfile(tx, payments),
      ),
    ).toBeNull();

    const created = await client.withTenant(t.tenantId, (tx) =>
      projectProfilesRepo.upsertProjectProfile(tx, {
        ...EMPTY_PROJECT_PROFILE,
        id: randomUUID(),
        tenantId: t.tenantId,
        projectId: payments,
        stack: "Node 20 + NestJS",
        testCommand: "pnpm test",
      }),
    );
    const replaced = await client.withTenant(t.tenantId, (tx) =>
      projectProfilesRepo.upsertProjectProfile(tx, {
        ...EMPTY_PROJECT_PROFILE,
        id: randomUUID(),
        tenantId: t.tenantId,
        projectId: payments,
        lintCommand: "pnpm lint",
      }),
    );
    expect(replaced.id).toBe(created.id);
    expect(replaced.stack).toBeNull();
    expect(replaced.testCommand).toBeNull();
    expect(replaced.lintCommand).toBe("pnpm lint");
    expect(
      await client.withTenant(t.tenantId, (tx) =>
        projectProfilesRepo.findProjectProfile(tx, checkout),
      ),
    ).toBeNull();
  });
});

describe("issueTemplatesRepo", () => {
  async function insert(
    t: Tenant,
    issueType: "feature" | "bug" | "chore" | "spike",
    projectId: string | null,
  ) {
    return client.withTenant(t.tenantId, (tx) =>
      issueTemplatesRepo.insertTemplate(tx, {
        id: randomUUID(),
        tenantId: t.tenantId,
        projectId,
        issueType,
        fields: FIELDS,
        createdBy: t.userId,
      }),
    );
  }

  it("lista o padrão do tenant sem projeto e, com projeto, também as sobreposições dele", async () => {
    const t = await createTenant();
    const [payments, checkout] = [await project(t, "Pagamentos"), await project(t, "Checkout")];
    const tenantBug = await insert(t, "bug", null);
    const tenantFeature = await insert(t, "feature", null);
    const paymentsBug = await insert(t, "bug", payments);
    await insert(t, "bug", checkout);
    expect(tenantBug.version).toBe(1);

    const tenantOnly = await client.withTenant(t.tenantId, (tx) =>
      issueTemplatesRepo.listTemplates(tx, { projectId: null }),
    );
    expect(tenantOnly.map((r) => r.id).sort()).toEqual([tenantBug.id, tenantFeature.id].sort());

    const withProject = await client.withTenant(t.tenantId, (tx) =>
      issueTemplatesRepo.listTemplates(tx, { projectId: payments }),
    );
    expect(withProject.map((r) => r.id).sort()).toEqual(
      [tenantBug.id, tenantFeature.id, paymentsBug.id].sort(),
    );
  });

  it("findTemplate acha pelo id e devolve nulo para template de outro tenant", async () => {
    const [a, b] = [await createTenant(), await createTenant()];
    const template = await insert(a, "bug", null);
    expect(
      (
        await client.withTenant(a.tenantId, (tx) =>
          issueTemplatesRepo.findTemplate(tx, template.id),
        )
      )?.id,
    ).toBe(template.id);
    expect(
      await client.withTenant(b.tenantId, (tx) => issueTemplatesRepo.findTemplate(tx, template.id)),
    ).toBeNull();
  });

  it("updateTemplateFields troca os campos e soma 1 à versão no próprio UPDATE", async () => {
    const t = await createTenant();
    const template = await insert(t, "bug", null);
    const next = [
      ...FIELDS,
      { key: "ambiente", label: "Ambiente", required: true, help: null, example: null },
    ];
    const [first, second] = await Promise.all([
      client.withTenant(t.tenantId, (tx) =>
        issueTemplatesRepo.updateTemplateFields(tx, template.id, next),
      ),
      client.withTenant(t.tenantId, (tx) =>
        issueTemplatesRepo.updateTemplateFields(tx, template.id, next),
      ),
    ]);
    expect([first?.version, second?.version].sort()).toEqual([2, 3]);
    const saved = await client.withTenant(t.tenantId, (tx) =>
      issueTemplatesRepo.findTemplate(tx, template.id),
    );
    expect(saved?.version).toBe(3);
    expect(saved?.fields).toEqual(next);
    expect(
      await client.withTenant(t.tenantId, (tx) =>
        issueTemplatesRepo.updateTemplateFields(tx, randomUUID(), next),
      ),
    ).toBeNull();
  });

  it("deleteTemplate remove só a linha pedida", async () => {
    const t = await createTenant();
    const payments = await project(t, "Pagamentos");
    const tenantBug = await insert(t, "bug", null);
    const paymentsBug = await insert(t, "bug", payments);
    expect(
      await client.withTenant(t.tenantId, (tx) =>
        issueTemplatesRepo.deleteTemplate(tx, tenantBug.id),
      ),
    ).toBe(true);
    expect(
      await client.withTenant(t.tenantId, (tx) =>
        issueTemplatesRepo.deleteTemplate(tx, tenantBug.id),
      ),
    ).toBe(false);
    const left = await client.withTenant(t.tenantId, (tx) =>
      issueTemplatesRepo.listTemplates(tx, { projectId: payments }),
    );
    expect(left.map((r) => r.id)).toEqual([paymentsBug.id]);
  });
});

// Adendo de 2026-12-06: perfil próprio do repositório.
describe("repositoryProfilesRepo", () => {
  const EMPTY = {
    stack: null,
    testCommand: null,
    lintCommand: null,
    typecheckCommand: null,
    buildCommand: null,
  };

  async function repository(t: Tenant, projectId: string, fullName: string) {
    const id = randomUUID();
    await client.withTenant(t.tenantId, (tx) =>
      repositoriesRepo.insertRepository(tx, {
        id,
        tenantId: t.tenantId,
        projectId,
        provider: "github",
        externalId: randomUUID(),
        fullName,
        defaultBranch: "main",
      }),
    );
    return id;
  }

  it("sem linha devolve nulo; o upsert cria e substitui; o delete diz se havia linha", async () => {
    const t = await createTenant();
    const payments = await project(t, "Pagamentos");
    const [api, web] = [
      await repository(t, payments, "acme/api"),
      await repository(t, payments, "acme/web"),
    ];
    const find = (id: string) =>
      client.withTenant(t.tenantId, (tx) => repositoryProfilesRepo.findRepositoryProfile(tx, id));
    expect(await find(web)).toBeNull();

    const created = await client.withTenant(t.tenantId, (tx) =>
      repositoryProfilesRepo.upsertRepositoryProfile(tx, {
        ...EMPTY,
        id: randomUUID(),
        tenantId: t.tenantId,
        repositoryId: web,
        stack: "Next.js",
        testCommand: "pnpm test",
      }),
    );
    const replaced = await client.withTenant(t.tenantId, (tx) =>
      repositoryProfilesRepo.upsertRepositoryProfile(tx, {
        ...EMPTY,
        id: randomUUID(),
        tenantId: t.tenantId,
        repositoryId: web,
        lintCommand: "pnpm lint",
      }),
    );
    expect(replaced.id).toBe(created.id);
    expect(replaced).toMatchObject({ stack: null, testCommand: null, lintCommand: "pnpm lint" });
    expect(await find(api)).toBeNull();

    const remove = () =>
      client.withTenant(t.tenantId, (tx) =>
        repositoryProfilesRepo.deleteRepositoryProfile(tx, web),
      );
    expect(await remove()).toBe(true);
    expect(await remove()).toBe(false);
    expect(await find(web)).toBeNull();
  });

  it("lista os perfis próprios dos repositórios de um projeto", async () => {
    const t = await createTenant();
    const [payments, crm] = [await project(t, "Pagamentos"), await project(t, "CRM")];
    const web = await repository(t, payments, "acme/web");
    await repository(t, payments, "acme/api");
    const other = await repository(t, crm, "acme/crm");
    for (const repositoryId of [web, other]) {
      await client.withTenant(t.tenantId, (tx) =>
        repositoryProfilesRepo.upsertRepositoryProfile(tx, {
          ...EMPTY,
          id: randomUUID(),
          tenantId: t.tenantId,
          repositoryId,
          stack: "Next.js",
        }),
      );
    }
    const rows = await client.withTenant(t.tenantId, (tx) =>
      repositoryProfilesRepo.listByProject(tx, payments),
    );
    expect(rows.map((r) => r.repositoryId)).toEqual([web]);
  });
});
