// Repositório de specs, versões e tarefas do plano (feature 011), contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDbClient,
  identityRepo,
  issuesRepo,
  projectsRepo,
  specsRepo,
  type DbClient,
} from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;

interface Tenant {
  tenantId: string;
  userId: string;
  projectId: string;
}

async function createTenant(): Promise<Tenant> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const projectId = randomUUID();
  const slug = `t-${tenantId.slice(0, 8)}`;
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${tenantId}, ${`Tenant ${slug}`}, ${slug}, ${`org_${tenantId}`})`),
  );
  await client.withTenant(tenantId, async (tx) => {
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `ana-${slug}@exemplo.com`,
      name: "Ana",
    });
    await projectsRepo.insertProject(tx, { id: projectId, tenantId, name: "Pagamentos" });
  });
  return { tenantId, userId, projectId };
}

let n = 0;
async function seedIssue(t: Tenant) {
  n += 1;
  return client.withTenant(t.tenantId, (tx) =>
    issuesRepo.insertIssue(tx, {
      id: randomUUID(),
      tenantId: t.tenantId,
      projectId: t.projectId,
      externalProvider: "jira",
      externalId: randomUUID(),
      externalKey: `PAG-${n}`,
      externalUrl: `https://acme.atlassian.net/browse/PAG-${n}`,
      title: `Tarefa ${n}`,
      issueType: "feature",
      state: "spec_generating",
    }),
  );
}

const REPOSITORY_ID = randomUUID();

type VersionInput = Parameters<typeof specsRepo.insertSpecVersion>[1];

const versionInput = (
  t: Tenant,
  issueId: string,
  baseVersion: number,
  overrides: Partial<VersionInput> = {},
): VersionInput => ({
  specId: randomUUID(),
  versionId: randomUUID(),
  tenantId: t.tenantId,
  issueId,
  baseVersion,
  repositoryId: REPOSITORY_ID,
  contentMd: `# Spec v${baseVersion + 1}`,
  planJson: { specVersion: baseVersion + 1 },
  contentSha256: String(baseVersion + 1)
    .repeat(64)
    .slice(0, 64),
  acceptanceCriteria: [{ code: "AC-1", text: "Gera o QR Code." }],
  sources: { ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc123" },
  createdBy: t.userId,
  addedTasks: [],
  invalidatedCodes: [],
  ...overrides,
});

const task = (code: string, covers = ["AC-1"]) => ({
  id: randomUUID(),
  code,
  description: `Tarefa ${code}`,
  coversAcceptanceCriteria: covers,
  expectedTests: null,
});

const save = (t: Tenant, input: VersionInput) =>
  client.withTenant(t.tenantId, (tx) => specsRepo.insertSpecVersion(tx, input));

const read = (t: Tenant, issueId: string) =>
  client.withTenant(t.tenantId, (tx) => specsRepo.findSpecByIssue(tx, issueId));

beforeAll(() => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
});

afterAll(async () => {
  await client.close();
});

describe("specsRepo.insertSpecVersion", () => {
  it("a v1 cria a spec, a versão e as tarefas pendentes; a leitura traz a versão atual e o plano", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t);
    expect(await read(t, issue.id)).toBeNull();
    const saved = await save(
      t,
      versionInput(t, issue.id, 0, { addedTasks: [task("T-1"), task("T-2")] }),
    );
    expect(saved).not.toBeNull();
    const spec = await read(t, issue.id);
    expect(spec!.spec).toMatchObject({
      issueId: issue.id,
      currentVersion: 1,
      approvedVersion: null,
    });
    expect(spec!.current).toMatchObject({
      version: 1,
      repositoryId: REPOSITORY_ID,
      contentMd: "# Spec v1",
      planJson: { specVersion: 1 },
      acceptanceCriteria: [{ code: "AC-1", text: "Gera o QR Code." }],
      sources: { claudeMdCommitSha: "abc123" },
      createdBy: t.userId,
    });
    expect(spec!.tasks.map((row) => [row.code, row.status, row.introducedInVersion])).toEqual([
      ["T-1", "pending", 1],
      ["T-2", "pending", 1],
    ]);
  });

  it("a v2 sobe a versão atual, invalida e acrescenta; as versões antigas continuam legíveis", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t);
    await save(t, versionInput(t, issue.id, 0, { addedTasks: [task("T-1"), task("T-2")] }));
    await save(
      t,
      versionInput(t, issue.id, 1, { addedTasks: [task("T-3")], invalidatedCodes: ["T-2"] }),
    );
    const spec = await read(t, issue.id);
    expect(spec!.spec.currentVersion).toBe(2);
    expect(spec!.current.contentMd).toBe("# Spec v2");
    expect(
      spec!.tasks.map((row) => [
        row.code,
        row.status,
        row.introducedInVersion,
        row.invalidatedInVersion,
      ]),
    ).toEqual([
      ["T-1", "pending", 1, null],
      ["T-2", "invalidated", 1, 2],
      ["T-3", "pending", 2, null],
    ]);
    const [v1, v3] = await client.withTenant(t.tenantId, async (tx) => [
      await specsRepo.findSpecVersion(tx, issue.id, 1),
      await specsRepo.findSpecVersion(tx, issue.id, 3),
    ]);
    expect(v1?.contentMd).toBe("# Spec v1");
    expect(v3).toBeNull();
  });

  it("duas gravações sobre a mesma base: só uma vence, na v1 e nas seguintes", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t);
    const first = await Promise.all([
      save(t, versionInput(t, issue.id, 0, { contentMd: "A", addedTasks: [task("T-1")] })),
      save(t, versionInput(t, issue.id, 0, { contentMd: "B", addedTasks: [task("T-1")] })),
    ]);
    expect(first.filter((result) => result !== null)).toHaveLength(1);
    const second = await Promise.all([
      save(t, versionInput(t, issue.id, 1, { addedTasks: [task("T-2")] })),
      save(t, versionInput(t, issue.id, 1, { addedTasks: [task("T-2")] })),
    ]);
    expect(second.filter((result) => result !== null)).toHaveLength(1);
    const spec = await read(t, issue.id);
    expect(spec!.spec.currentVersion).toBe(2);
    expect(spec!.tasks.map((row) => row.code)).toEqual(["T-1", "T-2"]);
    // Base atrasada (a atual é a 2) e base que ainda não existe: nada é gravado.
    expect(await save(t, versionInput(t, issue.id, 1))).toBeNull();
    expect(await save(t, versionInput(t, issue.id, 5))).toBeNull();
    expect((await read(t, issue.id))!.spec.currentVersion).toBe(2);
  });

  it("as tarefas saem em ordem de número (T-10 depois de T-9)", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t);
    const codes = Array.from({ length: 11 }, (_, index) => `T-${index + 1}`);
    await save(
      t,
      versionInput(t, issue.id, 0, { addedTasks: codes.reverse().map((code) => task(code)) }),
    );
    expect((await read(t, issue.id))!.tasks.map((row) => row.code).slice(-3)).toEqual([
      "T-9",
      "T-10",
      "T-11",
    ]);
  });
});

describe("specsRepo.approveSpec", () => {
  it("grava a versão aprovada só se ela ainda é a atual", async () => {
    const t = await createTenant();
    const issue = await seedIssue(t);
    await save(t, versionInput(t, issue.id, 0, { addedTasks: [task("T-1")] }));
    await save(t, versionInput(t, issue.id, 1));
    const approve = (version: number) =>
      client.withTenant(t.tenantId, (tx) => specsRepo.approveSpec(tx, issue.id, version));
    expect(await approve(1)).toBeNull();
    expect((await read(t, issue.id))!.spec.approvedVersion).toBeNull();
    expect(await approve(2)).toMatchObject({ currentVersion: 2, approvedVersion: 2 });
  });
});

describe("specsRepo — leituras de apoio", () => {
  it("versão atual e data por tarefa, para o aviso de tarefa editada depois da spec", async () => {
    const t = await createTenant();
    const [withSpec, without] = [await seedIssue(t), await seedIssue(t)];
    await save(t, versionInput(t, withSpec.id, 0, { addedTasks: [task("T-1")] }));
    const current = await client.withTenant(t.tenantId, (tx) =>
      specsRepo.currentVersionsByIssue(tx, [withSpec.id, without.id]),
    );
    expect([...current.keys()]).toEqual([withSpec.id]);
    expect(current.get(withSpec.id)).toMatchObject({ version: 1 });
    expect(current.get(withSpec.id)!.createdAt).toBeInstanceOf(Date);
    expect(
      await client.withTenant(t.tenantId, (tx) => specsRepo.currentVersionsByIssue(tx, [])),
    ).toEqual(new Map());
  });

  it("fontes: diz quais versões de regra e de documento não existem no tenant", async () => {
    const t = await createTenant();
    const unknown = [randomUUID(), randomUUID()];
    const missing = await client.withTenant(t.tenantId, async (tx) => ({
      rules: await specsRepo.missingRuleVersionIds(tx, unknown),
      documents: await specsRepo.missingDocumentVersionIds(tx, unknown),
      none: await specsRepo.missingRuleVersionIds(tx, []),
    }));
    expect(missing.rules.sort()).toEqual([...unknown].sort());
    expect(missing.documents.sort()).toEqual([...unknown].sort());
    expect(missing.none).toEqual([]);
  });

  it("outro tenant não enxerga a spec", async () => {
    const [acme, globex] = [await createTenant(), await createTenant()];
    const issue = await seedIssue(acme);
    await save(acme, versionInput(acme, issue.id, 0, { addedTasks: [task("T-1")] }));
    expect(await read(globex, issue.id)).toBeNull();
    expect(
      await client.withTenant(globex.tenantId, (tx) => specsRepo.findSpecVersion(tx, issue.id, 1)),
    ).toBeNull();
  });
});
