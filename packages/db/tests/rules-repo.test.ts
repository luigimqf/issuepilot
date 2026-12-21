// Repositório de regras (feature 005) contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDbClient,
  eventsRepo,
  appendEvent,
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

type RuleSeed = Partial<{
  scopeType: "tenant" | "project" | "repository";
  scopeId: string | null;
  title: string;
  description: string;
  category: "compliance" | "security" | "architecture" | "code" | "business";
  severity: "blocker" | "warning" | "info";
}>;

const ruleValues = (t: Tenant, seed: RuleSeed = {}) => ({
  id: randomUUID(),
  versionId: randomUUID(),
  tenantId: t.tenantId,
  scopeType: seed.scopeType ?? ("tenant" as const),
  scopeId: seed.scopeId ?? null,
  title: seed.title ?? "Nunca registrar dados pessoais em logs",
  description: seed.description ?? "Logs não podem conter CPF, e-mail ou telefone.",
  category: seed.category ?? ("compliance" as const),
  severity: seed.severity ?? ("blocker" as const),
});

function createRule(t: Tenant, seed: RuleSeed = {}) {
  return client.withTenant(t.tenantId, (tx) =>
    rulesRepo.insertRule(tx, { ...ruleValues(t, seed), createdBy: t.userId }),
  );
}

/** Documento com a versão 1, para a regra sugerida apontar (a FK chegou com a feature 006). */
async function documentVersion(
  t: { tenantId: string; userId: string },
  title = "politica-lgpd.pdf",
) {
  const doc = await client.withTenant(t.tenantId, (tx) =>
    knowledgeRepo.insertDocument(tx, {
      id: randomUUID(),
      versionId: randomUUID(),
      tenantId: t.tenantId,
      title,
      docType: "compliance",
      scopeType: "tenant",
      scopeId: null,
      uploadedBy: t.userId,
      file: {
        fileName: title,
        mimeType: "application/pdf",
        sizeBytes: 1450,
        sha256: "a".repeat(64),
      },
    }),
  );
  return { documentId: doc.id, versionId: doc.versions[0]!.id };
}

async function createSuggested(t: Tenant, seed: RuleSeed = {}, sourceDocumentVersionId?: string) {
  const source = sourceDocumentVersionId ?? (await documentVersion(t)).versionId;
  return client.withTenant(t.tenantId, (tx) =>
    rulesRepo.insertSuggestedRule(tx, { ...ruleValues(t, seed), sourceDocumentVersionId: source }),
  );
}

const list = (t: Tenant, options: Partial<rulesRepo.ListRulesOptions> = {}) =>
  client.withTenant(t.tenantId, (tx) =>
    rulesRepo.listRules(tx, { projectIds: null, page: 1, pageSize: 100, ...options }),
  );

let acme: Tenant;

beforeAll(async () => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
  acme = await createTenant();
});

afterAll(async () => {
  await client.close();
});

describe("escrita", () => {
  it("criar grava a regra ativa e a versão 1", async () => {
    const rule = await createRule(acme);
    expect(rule).toMatchObject({
      status: "active",
      scopeType: "tenant",
      scopeId: null,
      projectId: null,
      scopeName: null,
      currentVersion: 1,
      consistencyCheckedVersion: null,
      title: "Nunca registrar dados pessoais em logs",
      category: "compliance",
      severity: "blocker",
      sourceDocumentVersionId: null,
      sourceDocument: null,
      approvedBy: null,
      approvedByName: null,
    });
    const versions = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.listRuleVersions(tx, rule.id),
    );
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      id: rule.currentVersionId,
      version: 1,
      createdBy: acme.userId,
      createdByName: "Tech Lead",
    });
  });

  it("sugerida nasce sem autor, com o documento de origem", async () => {
    const source = await documentVersion(acme);
    const rule = await createSuggested(acme, {}, source.versionId);
    expect(rule).toMatchObject({
      status: "suggested",
      sourceDocumentVersionId: source.versionId,
      sourceDocument: { documentId: source.documentId, title: "politica-lgpd.pdf", version: 1 },
    });
    const [version] = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.listRuleVersions(tx, rule.id),
    );
    expect(version).toMatchObject({ createdBy: null, createdByName: null });
  });

  it("addRuleVersion sobe a versão e troca o conteúdo atual", async () => {
    const rule = await createRule(acme);
    const updated = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.addRuleVersion(tx, rule.id, {
        versionId: randomUUID(),
        title: rule.title,
        description: rule.description,
        category: rule.category,
        severity: "warning",
        createdBy: acme.userId,
      }),
    );
    expect(updated).toMatchObject({ currentVersion: 2, severity: "warning" });
    expect(updated!.currentVersionId).not.toBe(rule.currentVersionId);
    const versions = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.listRuleVersions(tx, rule.id),
    );
    expect(versions.map((v) => [v.version, v.severity])).toEqual([
      [2, "warning"],
      [1, "blocker"],
    ]);
  });

  // Feature 015: a auditoria mostra o texto da versão citada, não o da versão atual.
  it("listRuleVersionsByIds devolve o texto de cada versão pedida, sem repetir", async () => {
    const rule = await createRule(acme);
    const updated = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.addRuleVersion(tx, rule.id, {
        versionId: randomUUID(),
        title: rule.title,
        description: "Texto novo da regra.",
        category: rule.category,
        severity: "warning",
        createdBy: acme.userId,
      }),
    );
    const byIds = (ids: string[]) =>
      client.withTenant(acme.tenantId, (tx) => rulesRepo.listRuleVersionsByIds(tx, ids));
    const both = await byIds([
      updated!.currentVersionId,
      rule.currentVersionId,
      rule.currentVersionId,
      randomUUID(),
    ]);
    expect(both.map((v) => [v.ruleId, v.version, v.description, v.severity])).toEqual([
      [rule.id, 1, rule.description, "blocker"],
      [rule.id, 2, "Texto novo da regra.", "warning"],
    ]);
    expect(await byIds([])).toEqual([]);
  });

  it("duas edições simultâneas geram as versões 2 e 3", async () => {
    const rule = await createRule(acme);
    const edit = (severity: "warning" | "info") =>
      client.withTenant(acme.tenantId, (tx) =>
        rulesRepo.addRuleVersion(tx, rule.id, {
          versionId: randomUUID(),
          title: rule.title,
          description: rule.description,
          category: rule.category,
          severity,
          createdBy: acme.userId,
        }),
      );
    const results = await Promise.all([edit("warning"), edit("info")]);
    expect(results.map((r) => r!.currentVersion).sort()).toEqual([2, 3]);
    const versions = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.listRuleVersions(tx, rule.id),
    );
    expect(versions.map((v) => v.version)).toEqual([3, 2, 1]);
  });

  it("addRuleVersion não edita regra que não está ativa", async () => {
    const rule = await createSuggested(acme);
    const updated = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.addRuleVersion(tx, rule.id, {
        versionId: randomUUID(),
        title: "Outro",
        description: rule.description,
        category: rule.category,
        severity: rule.severity,
        createdBy: acme.userId,
      }),
    );
    expect(updated).toBeNull();
  });

  it("setRuleStatus só muda a partir do status esperado e grava o aprovador", async () => {
    const rule = await createSuggested(acme);
    const approved = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.setRuleStatus(tx, rule.id, {
        from: "suggested",
        to: "active",
        approvedBy: acme.userId,
      }),
    );
    expect(approved).toMatchObject({
      status: "active",
      approvedBy: acme.userId,
      approvedByName: "Tech Lead",
      sourceDocumentVersionId: rule.sourceDocumentVersionId,
    });
    expect(approved!.approvedAt).toBeInstanceOf(Date);
    const again = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.setRuleStatus(tx, rule.id, { from: "suggested", to: "rejected" }),
    );
    expect(again).toBeNull();
  });

  it("corrida de duas decisões: só uma vence", async () => {
    const rule = await createSuggested(acme);
    const decide = (to: "active" | "rejected") =>
      client.withTenant(acme.tenantId, (tx) =>
        rulesRepo.setRuleStatus(tx, rule.id, { from: "suggested", to }),
      );
    const results = await Promise.all([decide("active"), decide("rejected")]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });

  it("retireRepositoryRules arquiva as ativas e recusa as sugeridas, só daquele repositório", async () => {
    const t = await createTenant();
    const projectId = await project(t, "Pagamentos");
    const web = await repository(t, projectId, `acme/web-${randomUUID().slice(0, 6)}`);
    const payments = await repository(t, projectId, `acme/payments-${randomUUID().slice(0, 6)}`);
    const ofWeb = await createRule(t, { scopeType: "repository", scopeId: web });
    const suggestedOfWeb = await createSuggested(t, { scopeType: "repository", scopeId: web });
    const ofPayments = await createRule(t, { scopeType: "repository", scopeId: payments });
    const ofProject = await createRule(t, { scopeType: "project", scopeId: projectId });
    const ofTenant = await createRule(t);

    const { archived, rejected } = await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.retireRepositoryRules(tx, web),
    );
    expect(archived.map((r) => r.id)).toEqual([ofWeb.id]);
    expect(archived[0]).toMatchObject({ status: "archived", scopeId: web });
    expect(rejected.map((r) => r.id)).toEqual([suggestedOfWeb.id]);
    expect(rejected[0]).toMatchObject({ status: "rejected", scopeId: web });

    const status = async (id: string) =>
      (await client.withTenant(t.tenantId, (tx) => rulesRepo.findRule(tx, id)))!.status;
    expect(await status(suggestedOfWeb.id)).toBe("rejected");
    expect(await status(ofPayments.id)).toBe("active");
    expect(await status(ofProject.id)).toBe("active");
    expect(await status(ofTenant.id)).toBe("active");
  });

  it("o evento da regra grava rule_version_ids", async () => {
    const t = await createTenant();
    const rule = await createRule(t);
    await client.withTenant(t.tenantId, (tx) =>
      appendEvent(tx, {
        tenantId: t.tenantId,
        eventType: "rule.version_created",
        actorType: "user",
        actorId: t.userId,
        ruleVersionIds: [rule.currentVersionId],
        payload: { ruleId: rule.id },
      }),
    );
    const events = await client.withTenant(t.tenantId, (tx) =>
      eventsRepo.listEventsByType(tx, "rule.version_created"),
    );
    expect(events.map((e) => e.ruleVersionIds)).toEqual([[rule.currentVersionId]]);
  });
});

describe("leitura", () => {
  let t: Tenant;
  let pagamentos: string;
  let checkout: string;
  let payments: string;
  let web: string;
  let checkoutRepo: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTenant();
    pagamentos = await project(t, "Pagamentos");
    checkout = await project(t, "Checkout");
    payments = await repository(t, pagamentos, "acme/payments");
    web = await repository(t, pagamentos, "acme/web");
    checkoutRepo = await repository(t, checkout, "acme/checkout");
    const seed = async (key: string, s: RuleSeed) => {
      ids[key] = (await createRule(t, s)).id;
    };
    await seed("tenant", {
      title: "A regra de tenant",
      severity: "blocker",
      category: "compliance",
    });
    await seed("project", {
      title: "B regra de Pagamentos",
      scopeType: "project",
      scopeId: pagamentos,
      severity: "warning",
      category: "architecture",
    });
    await seed("web", {
      title: "C regra de acme/web",
      scopeType: "repository",
      scopeId: web,
      severity: "info",
      category: "code",
    });
    await seed("checkout", {
      title: "D regra de Checkout",
      scopeType: "project",
      scopeId: checkout,
    });
    await seed("checkoutRepo", {
      title: "E regra de acme/checkout",
      scopeType: "repository",
      scopeId: checkoutRepo,
    });
    ids.suggested = (await createSuggested(t, { title: "F sugerida" })).id;
    const archived = await createRule(t, { title: "G arquivada" });
    ids.archived = archived.id;
    await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.setRuleStatus(tx, archived.id, { from: "active", to: "archived" }),
    );
    const rejected = await createSuggested(t, { title: "H recusada" });
    ids.rejected = rejected.id;
    await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.setRuleStatus(tx, rejected.id, { from: "suggested", to: "rejected" }),
    );
  });

  it("sem filtro: todas, em ordem de título, com escopo resolvido", async () => {
    const { rows, total } = await list(t);
    expect(total).toBe(8);
    expect(rows.map((r) => r.id)).toEqual([
      ids.tenant,
      ids.project,
      ids.web,
      ids.checkout,
      ids.checkoutRepo,
      ids.suggested,
      ids.archived,
      ids.rejected,
    ]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(ids.tenant!)).toMatchObject({ scopeName: null, projectId: null });
    expect(byId.get(ids.project!)).toMatchObject({
      scopeName: "Pagamentos",
      projectId: pagamentos,
    });
    expect(byId.get(ids.web!)).toMatchObject({ scopeName: "acme/web", projectId: pagamentos });
  });

  it("filtros de status, severidade e categoria, sozinhos e combinados", async () => {
    expect((await list(t, { status: "suggested" })).rows.map((r) => r.id)).toEqual([ids.suggested]);
    expect((await list(t, { status: "suggested" })).total).toBe(1);
    expect((await list(t, { severity: "warning" })).rows.map((r) => r.id)).toEqual([ids.project]);
    expect((await list(t, { category: "code" })).rows.map((r) => r.id)).toEqual([ids.web]);
    expect(
      (await list(t, { status: "active", severity: "blocker", category: "compliance" })).rows.map(
        (r) => r.id,
      ),
    ).toEqual([ids.tenant, ids.checkout, ids.checkoutRepo]);
    expect((await list(t, { status: "archived", severity: "info" })).rows).toEqual([]);
  });

  it("paginação com o total", async () => {
    const first = await list(t, { page: 1, pageSize: 3 });
    const third = await list(t, { page: 3, pageSize: 3 });
    expect(first.total).toBe(8);
    expect(first.rows.map((r) => r.id)).toEqual([ids.tenant, ids.project, ids.web]);
    expect(third.rows.map((r) => r.id)).toEqual([ids.archived, ids.rejected]);
  });

  it("visibilidade restrita a um projeto: tenant, o projeto e os repositórios dele", async () => {
    const { rows, total } = await list(t, { projectIds: [pagamentos], status: "active" });
    expect(rows.map((r) => r.id)).toEqual([ids.tenant, ids.project, ids.web]);
    expect(total).toBe(3);
  });

  it("sem nenhum projeto visível: só as regras de tenant", async () => {
    const { rows } = await list(t, { projectIds: [], status: "active" });
    expect(rows.map((r) => r.id)).toEqual([ids.tenant]);
  });

  it("efetivas: só ativas de tenant, do projeto do repositório e do próprio repositório", async () => {
    const effective = (repositoryId: string, projectId: string) =>
      client.withTenant(t.tenantId, (tx) =>
        rulesRepo.listEffectiveRules(tx, { id: repositoryId, projectId }),
      );
    expect((await effective(payments, pagamentos)).map((r) => r.id)).toEqual([
      ids.tenant,
      ids.project,
    ]);
    expect((await effective(web, pagamentos)).map((r) => r.id)).toEqual([
      ids.tenant,
      ids.project,
      ids.web,
    ]);
    expect((await effective(checkoutRepo, checkout)).map((r) => r.id)).toEqual([
      ids.tenant,
      ids.checkout,
      ids.checkoutRepo,
    ]);
  });

  it("listActiveRules traz todas as ativas", async () => {
    const rows = await client.withTenant(t.tenantId, (tx) => rulesRepo.listActiveRules(tx));
    expect(rows.map((r) => r.id).sort()).toEqual(
      [ids.tenant, ids.project, ids.web, ids.checkout, ids.checkoutRepo].sort(),
    );
  });

  it("regra de repositório desvinculado fica sem nome e sem projeto", async () => {
    const other = await createTenant();
    const projectId = await project(other, "Pagamentos");
    const gone = await repository(other, projectId, "acme/legacy");
    const rule = await createRule(other, { scopeType: "repository", scopeId: gone });
    await client.withTenant(other.tenantId, async (tx) => {
      await rulesRepo.retireRepositoryRules(tx, gone);
      await repositoriesRepo.deleteRepository(tx, gone);
    });
    const found = await client.withTenant(other.tenantId, (tx) => rulesRepo.findRule(tx, rule.id));
    expect(found).toMatchObject({
      status: "archived",
      scopeId: gone,
      scopeName: null,
      projectId: null,
    });
  });

  it("findRule não enxerga regra de outro tenant", async () => {
    const found = await client.withTenant(acme.tenantId, (tx) =>
      rulesRepo.findRule(tx, ids.tenant!),
    );
    expect(found).toBeNull();
  });
});

describe("regras sugeridas a partir de um documento (feature 006)", () => {
  it("listRuleTitlesFromDocument traz os títulos de todas as versões do documento, em qualquer status", async () => {
    const t = await createTenant();
    const source = await documentVersion(t);
    const v2 = await client.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.addDocumentVersion(tx, source.documentId, {
        versionId: randomUUID(),
        uploadedBy: t.userId,
        file: {
          fileName: "politica-lgpd.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1450,
          sha256: "b".repeat(64),
        },
      }),
    );
    const other = await documentVersion(t, "guia-api.md");
    const pending = await createSuggested(t, { title: "Pendente" }, source.versionId);
    const approved = await createSuggested(t, { title: "Aprovada" }, source.versionId);
    const rejected = await createSuggested(t, { title: "Recusada" }, v2!.versions[0]!.id);
    await createSuggested(t, { title: "De outro documento" }, other.versionId);
    await createRule(t, { title: "Criada no console" });
    await client.withTenant(t.tenantId, async (tx) => {
      await rulesRepo.setRuleStatus(tx, approved.id, {
        from: "suggested",
        to: "active",
        approvedBy: t.userId,
      });
      await rulesRepo.setRuleStatus(tx, rejected.id, { from: "suggested", to: "rejected" });
    });
    const titles = await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.listRuleTitlesFromDocument(tx, source.documentId),
    );
    expect(titles.sort()).toEqual(["Aprovada", "Pendente", "Recusada"]);
    expect(pending.sourceDocument).toEqual({
      documentId: source.documentId,
      title: "politica-lgpd.pdf",
      version: 1,
    });
  });

  it("rejectSuggestedRulesOfDocument recusa só as sugeridas pendentes daquele documento", async () => {
    const t = await createTenant();
    const source = await documentVersion(t);
    const other = await documentVersion(t, "guia-api.md");
    const pending = await createSuggested(t, { title: "Pendente" }, source.versionId);
    const approved = await createSuggested(t, { title: "Aprovada" }, source.versionId);
    const ofOther = await createSuggested(t, { title: "De outro documento" }, other.versionId);
    await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.setRuleStatus(tx, approved.id, {
        from: "suggested",
        to: "active",
        approvedBy: t.userId,
      }),
    );
    const rejected = await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.rejectSuggestedRulesOfDocument(tx, source.documentId),
    );
    expect(rejected.map((rule) => [rule.id, rule.status])).toEqual([[pending.id, "rejected"]]);
    const statuses = await client.withTenant(t.tenantId, async (tx) =>
      Promise.all(
        [approved, ofOther].map(async (r) => (await rulesRepo.findRule(tx, r.id))?.status),
      ),
    );
    expect(statuses).toEqual(["active", "suggested"]);
    const again = await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.rejectSuggestedRulesOfDocument(tx, source.documentId),
    );
    expect(again).toEqual([]);
  });

  it("a lista de regras traz a origem resolvida", async () => {
    const t = await createTenant();
    const source = await documentVersion(t);
    await createSuggested(t, { title: "Sugerida" }, source.versionId);
    await createRule(t, { title: "Do console" });
    const { rows } = await list(t);
    expect(rows.map((rule) => [rule.title, rule.sourceDocument?.title ?? null])).toEqual([
      ["Do console", null],
      ["Sugerida", "politica-lgpd.pdf"],
    ]);
  });
});
