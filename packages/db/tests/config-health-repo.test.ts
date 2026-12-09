// Consultas da feature 008 (achados `CLAUDE.md` × regra, hashes do repositório, documentos com falha) contra
// Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  consistencyFindingsRepo,
  createDbClient,
  identityRepo,
  knowledgeRepo,
  projectsRepo,
  repositoriesRepo,
  rulesRepo,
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
      email: `lead-${tenantId.slice(0, 8)}@exemplo.com`,
      name: "Tech Lead",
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

function rule(
  t: Tenant,
  title: string,
  scope: { scopeType: "tenant" | "project" | "repository"; scopeId: string | null } = {
    scopeType: "tenant",
    scopeId: null,
  },
) {
  return client.withTenant(t.tenantId, (tx) =>
    rulesRepo.insertRule(tx, {
      id: randomUUID(),
      versionId: randomUUID(),
      tenantId: t.tenantId,
      ...scope,
      title,
      description: "Descrição.",
      category: "security",
      severity: "blocker",
      createdBy: t.userId,
    }),
  );
}

const claudeMdFinding = (
  t: Tenant,
  repositoryId: string,
  ruleVersionId: string,
  explanation = "O arquivo contradiz a regra.",
) =>
  client.withTenant(t.tenantId, (tx) =>
    consistencyFindingsRepo.insertFinding(tx, {
      id: randomUUID(),
      tenantId: t.tenantId,
      kind: "claude_md_rule",
      repositoryId,
      claudeMdCommitSha: "abc123",
      ruleVersionIds: [ruleVersionId],
      explanation,
    }),
  );

const open = (t: Tenant, repositoryIds: string[]) =>
  client.withTenant(t.tenantId, (tx) =>
    consistencyFindingsRepo.listOpenClaudeMdFindings(tx, repositoryIds),
  );

const check = (t: Tenant, repositoryId: string, sha: string | null, status = "valid" as const) =>
  client.withTenant(t.tenantId, (tx) =>
    repositoriesRepo.saveClaudeMdCheck(tx, repositoryId, {
      status: sha === null ? "missing" : status,
      missingSections: [],
      commitSha: "abc123",
      contentSha256: sha,
      checkedAt: new Date(),
    }),
  );

beforeAll(() => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
});

afterAll(async () => {
  await client.close();
});

describe("achados CLAUDE.md × regra", () => {
  it("dois repositórios cabem com a mesma versão de regra; a repetição no mesmo repositório, não", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const a = await repository(t, pag, "acme/payments");
    const b = await repository(t, pag, "acme/checkout");
    const r = await rule(t, "Toda rota pública exige autenticação");
    expect(await claudeMdFinding(t, a, r.currentVersionId)).toBe(true);
    expect(await claudeMdFinding(t, b, r.currentVersionId)).toBe(true);
    expect(await claudeMdFinding(t, a, r.currentVersionId)).toBe(false);
    const found = await open(t, [a, b]);
    expect(found.map((f) => f.repositoryId).sort()).toEqual([a, b].sort());
    expect(found[0]).toMatchObject({
      ruleId: r.id,
      ruleVersionId: r.currentVersionId,
      ruleTitle: "Toda rota pública exige autenticação",
      ruleVersion: 1,
      explanation: "O arquivo contradiz a regra.",
      claudeMdCommitSha: "abc123",
    });
    expect(await open(t, [])).toEqual([]);
    // O achado de CLAUDE.md não aparece como aviso regra × regra.
    const ruleRule = await client.withTenant(t.tenantId, (tx) =>
      consistencyFindingsRepo.listOpenFindingsForRules(tx, [r.id]),
    );
    expect(ruleRule).toEqual([]);
  });

  it("o par regra × regra continua único por tenant", async () => {
    const t = await createTenant();
    const a = await rule(t, "A");
    const b = await rule(t, "B");
    const pair = () =>
      client.withTenant(t.tenantId, (tx) =>
        consistencyFindingsRepo.insertFinding(tx, {
          id: randomUUID(),
          tenantId: t.tenantId,
          kind: "rule_rule",
          ruleVersionIds: [b.currentVersionId, a.currentVersionId],
          explanation: "Contradizem-se.",
        }),
      );
    expect(await pair()).toBe(true);
    expect(await pair()).toBe(false);
  });

  it("resolve por repositório, ou só os de uma regra no repositório", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const a = await repository(t, pag, "acme/payments");
    const b = await repository(t, pag, "acme/checkout");
    const r1 = await rule(t, "R1");
    const r2 = await rule(t, "R2");
    await claudeMdFinding(t, a, r1.currentVersionId);
    await claudeMdFinding(t, a, r2.currentVersionId);
    await claudeMdFinding(t, b, r1.currentVersionId);

    const onlyRule = await client.withTenant(t.tenantId, (tx) =>
      consistencyFindingsRepo.resolveClaudeMdFindings(tx, a, { ruleId: r1.id }),
    );
    expect(onlyRule).toBe(1);
    expect((await open(t, [a])).map((f) => f.ruleId)).toEqual([r2.id]);
    expect(await open(t, [b])).toHaveLength(1);

    const all = await client.withTenant(t.tenantId, (tx) =>
      consistencyFindingsRepo.resolveClaudeMdFindings(tx, a),
    );
    expect(all).toBe(1);
    expect(await open(t, [a])).toEqual([]);
    expect(await open(t, [b])).toHaveLength(1);
    // Resolvido, o mesmo achado pode ser gravado de novo.
    expect(await claudeMdFinding(t, a, r1.currentVersionId)).toBe(true);
  });

  it("regra que ganha versão resolve também os achados de CLAUDE.md que a citam", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const a = await repository(t, pag, "acme/payments");
    const r = await rule(t, "R");
    await claudeMdFinding(t, a, r.currentVersionId);
    const resolved = await client.withTenant(t.tenantId, (tx) =>
      consistencyFindingsRepo.resolveFindingsForRule(tx, r.id),
    );
    expect(resolved).toBe(1);
    expect(await open(t, [a])).toEqual([]);
  });

  it("isolamento: outro tenant não enxerga nem resolve", async () => {
    const t = await createTenant();
    const other = await createTenant();
    const pag = await project(t, "Pagamentos");
    const a = await repository(t, pag, "acme/payments");
    const r = await rule(t, "R");
    await claudeMdFinding(t, a, r.currentVersionId);
    expect(await open(other, [a])).toEqual([]);
    const resolved = await client.withTenant(other.tenantId, (tx) =>
      consistencyFindingsRepo.resolveClaudeMdFindings(tx, a),
    );
    expect(resolved).toBe(0);
    expect(await open(t, [a])).toHaveLength(1);
  });
});

describe("hashes do CLAUDE.md no repositório", () => {
  it("grava o hash do conteúdo validado e o apaga quando o arquivo some", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const a = await repository(t, pag, "acme/payments");
    expect((await check(t, a, "h1"))?.claudeMdContentSha256).toBe("h1");
    expect((await check(t, a, null))?.claudeMdContentSha256).toBeNull();
  });

  it("arquivo que some apaga também o hash comparado; conteúdo novo não mexe nele", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const a = await repository(t, pag, "acme/payments");
    await check(t, a, "h1");
    await client.withTenant(t.tenantId, (tx) =>
      repositoriesRepo.markClaudeMdConsistencyChecked(tx, a, "h1"),
    );
    // Conteúdo novo: o comparado continua o antigo (o worker decide pela diferença).
    expect((await check(t, a, "h2"))?.claudeMdConsistencySha256).toBe("h1");
    // Sem arquivo: o mesmo conteúdo, se voltar, precisa ser comparado de novo.
    expect((await check(t, a, null))?.claudeMdConsistencySha256).toBeNull();
  });

  it("marca o conteúdo comparado só se o hash ainda é o mesmo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const a = await repository(t, pag, "acme/payments");
    await check(t, a, "h1");
    const mark = (sha: string) =>
      client.withTenant(t.tenantId, (tx) =>
        repositoriesRepo.markClaudeMdConsistencyChecked(tx, a, sha),
      );
    expect(await mark("outro")).toBe(false);
    expect(await mark("h1")).toBe(true);
    const row = await client.withTenant(t.tenantId, (tx) => repositoriesRepo.findRepository(tx, a));
    expect(row?.claudeMdConsistencySha256).toBe("h1");
  });

  it("acha os repositórios já comparados com o mesmo conteúdo", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const a = await repository(t, pag, "acme/payments");
    const b = await repository(t, pag, "acme/checkout");
    const c = await repository(t, pag, "acme/web");
    for (const id of [a, b, c]) await check(t, id, id === c ? "h2" : "h1");
    await client.withTenant(t.tenantId, async (tx) => {
      await repositoriesRepo.markClaudeMdConsistencyChecked(tx, b, "h1");
      await repositoriesRepo.markClaudeMdConsistencyChecked(tx, c, "h2");
    });
    const same = await client.withTenant(t.tenantId, (tx) =>
      repositoriesRepo.listComparedWithContent(tx, "h1", a),
    );
    expect(same.map((r) => r.id)).toEqual([b]);
  });

  it("isolamento: repositório gêmeo de outro tenant (mesmo nome, mesmo conteúdo) nunca aparece", async () => {
    // O hash vem do conteúdo: dois tenants com o mesmo CLAUDE.md têm o mesmo hash de verdade.
    const sha = `sha-${randomUUID()}`;
    const mine = await createTenant();
    const other = await createTenant();
    const [a, twin, foreign] = await Promise.all([
      project(mine, "Pagamentos").then((id) => repository(mine, id, "acme/payments")),
      project(mine, "Checkout").then((id) => repository(mine, id, "acme/checkout")),
      project(other, "Pagamentos").then((id) => repository(other, id, "acme/payments")),
    ]);
    await check(mine, a, sha);
    for (const [t, id] of [
      [mine, twin],
      [other, foreign],
    ] as const) {
      await check(t, id, sha);
      await client.withTenant(t.tenantId, (tx) =>
        repositoriesRepo.markClaudeMdConsistencyChecked(tx, id, sha),
      );
      // Cada gêmeo tem um achado próprio: é dele que a cópia sairia.
      await claudeMdFinding(t, id, (await rule(t, "R")).currentVersionId);
    }

    const twins = await client.withTenant(mine.tenantId, (tx) =>
      repositoriesRepo.listComparedWithContent(tx, sha, a),
    );
    expect(twins.map((r) => r.id)).toEqual([twin]);
    // Os achados que a cópia lê são só os do gêmeo do próprio tenant, mesmo pedindo o id do outro.
    const findings = await open(mine, [twin, foreign]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.repositoryId).toBe(twin);
    // Do outro lado, o mesmo: só o dele.
    const theirs = await client.withTenant(other.tenantId, (tx) =>
      repositoriesRepo.listComparedWithContent(tx, sha, randomUUID()),
    );
    expect(theirs.map((r) => r.id)).toEqual([foreign]);
  });

  it("lista os repositórios de vários projetos e os do escopo de uma regra", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const chk = await project(t, "Checkout");
    const a = await repository(t, pag, "acme/payments");
    const b = await repository(t, pag, "acme/legacy");
    const c = await repository(t, chk, "acme/checkout");
    const names = (rows: Array<{ fullName: string }>) => rows.map((r) => r.fullName);
    const run = <T>(fn: Parameters<typeof client.withTenant<T>>[1]) =>
      client.withTenant(t.tenantId, fn);

    expect(names(await run((tx) => repositoriesRepo.listByProjects(tx, [pag])))).toEqual([
      "acme/legacy",
      "acme/payments",
    ]);
    expect(await run((tx) => repositoriesRepo.listByProjects(tx, []))).toEqual([]);
    expect(names(await run((tx) => repositoriesRepo.listForRuleScope(tx, "tenant", null)))).toEqual(
      ["acme/checkout", "acme/legacy", "acme/payments"],
    );
    expect(names(await run((tx) => repositoriesRepo.listForRuleScope(tx, "project", chk)))).toEqual(
      ["acme/checkout"],
    );
    expect(
      names(await run((tx) => repositoriesRepo.listForRuleScope(tx, "repository", a))),
    ).toEqual(["acme/payments"]);
    expect(b).toBeTruthy();
    expect(c).toBeTruthy();
  });
});

describe("documentos com falha de ingestão", () => {
  async function document(
    t: Tenant,
    scope: { scopeType: "tenant" | "project" | "repository"; scopeId: string | null },
    state: "failed" | "indexed" | "archived-failed",
  ) {
    const doc = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.insertDocument(tx, {
        id: randomUUID(),
        versionId: randomUUID(),
        tenantId: t.tenantId,
        title: `doc-${randomUUID().slice(0, 6)}.md`,
        docType: "compliance",
        ...scope,
        uploadedBy: t.userId,
        file: {
          fileName: "doc.md",
          mimeType: "text/markdown",
          sizeBytes: 10,
          sha256: "a".repeat(64),
        },
      }),
    );
    const status = state === "indexed" ? "indexed" : "failed";
    await client.withTenant(t.tenantId, (tx) =>
      tx.execute(rawSql`
        update knowledge_document_versions set ingestion_status = ${status}::ingestion_status
        where id = ${doc.versions[0]!.id}`),
    );
    if (state === "archived-failed") {
      await client.withTenant(t.tenantId, (tx) =>
        tx.execute(rawSql`update knowledge_documents set archived_at = now() where id = ${doc.id}`),
      );
    }
  }

  it("conta só os não arquivados com a versão atual failed, no escopo pedido", async () => {
    const t = await createTenant();
    const pag = await project(t, "Pagamentos");
    const chk = await project(t, "Checkout");
    const repo = await repository(t, pag, "acme/payments");
    await document(t, { scopeType: "tenant", scopeId: null }, "failed");
    await document(t, { scopeType: "tenant", scopeId: null }, "indexed");
    await document(t, { scopeType: "tenant", scopeId: null }, "archived-failed");
    await document(t, { scopeType: "project", scopeId: pag }, "failed");
    await document(t, { scopeType: "project", scopeId: chk }, "failed");
    await document(t, { scopeType: "repository", scopeId: repo }, "failed");

    const count = (scope: { projectId?: string; repositoryIds?: string[] }) =>
      client.withTenant(t.tenantId, (tx) => knowledgeRepo.countFailedDocuments(tx, scope));
    expect(await count({})).toBe(1);
    expect(await count({ projectId: pag })).toBe(2);
    expect(await count({ projectId: pag, repositoryIds: [repo] })).toBe(3);
    expect(await count({ projectId: chk, repositoryIds: [] })).toBe(2);
    const other = await createTenant();
    expect(
      await client.withTenant(other.tenantId, (tx) => knowledgeRepo.countFailedDocuments(tx, {})),
    ).toBe(0);
  });
});
