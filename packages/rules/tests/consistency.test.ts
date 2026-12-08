// Checagem de consistência regra × regra (feature 005) contra Postgres real, com o juiz fake.
import { AiOutputError, fakeUsage, FakeRuleConsistencyJudge } from "@issue-pilot/ai";
import {
  aiUsageRepo,
  consistencyFindingsRepo,
  createDbClient,
  enterTenant,
  identityRepo,
  knowledgeRepo,
  projectsRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type RuleView,
  type Tx,
} from "@issue-pilot/db";
import { RULE_CONSISTENCY_MAX_FAILURES } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkRuleConsistency, EXAMPLE_RULES, RULE_CONSISTENCY_BATCH_SIZE } from "../src/index.js";

let db: DbClient;

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await db.close();
});

const CPF = "Logs devem incluir o CPF para rastreio";
const NO_PII = "Nunca registrar dados pessoais em logs";

type Tenant = { tenantId: string; userId: string };

async function createTenant(): Promise<Tenant> {
  const tenantId = uuidv7();
  const userId = uuidv7();
  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: tenantId,
      name: "Regras",
      slug: `regras-${tenantId.slice(-12)}`,
      workosOrganizationId: `org_${tenantId}`,
    });
    await enterTenant(tx, tenantId);
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `lead@${tenantId}.test`,
      name: "Tech Lead",
    });
  });
  return { tenantId, userId };
}

/** Versão de documento para a regra sugerida apontar (FK da feature 006). */
async function documentVersion(tx: Tx, t: Tenant): Promise<string> {
  const doc = await knowledgeRepo.insertDocument(tx, {
    id: uuidv7(),
    versionId: uuidv7(),
    tenantId: t.tenantId,
    title: "politica-lgpd.pdf",
    docType: "compliance",
    scopeType: "tenant",
    scopeId: null,
    uploadedBy: t.userId,
    file: {
      fileName: "politica-lgpd.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1450,
      sha256: "a".repeat(64),
    },
  });
  return doc.versions[0]!.id;
}

async function project(t: Tenant, name: string): Promise<string> {
  const id = uuidv7();
  await db.withTenant(t.tenantId, (tx) =>
    projectsRepo.insertProject(tx, { id, tenantId: t.tenantId, name }),
  );
  return id;
}

async function repository(t: Tenant, projectId: string, fullName: string): Promise<string> {
  const id = uuidv7();
  await db.withTenant(t.tenantId, (tx) =>
    repositoriesRepo.insertRepository(tx, {
      id,
      tenantId: t.tenantId,
      projectId,
      provider: "github",
      externalId: uuidv7(),
      fullName,
      defaultBranch: "main",
    }),
  );
  return id;
}

function createRule(
  t: Tenant,
  title: string,
  scope: { scopeType: "tenant" | "project" | "repository"; scopeId: string | null } = {
    scopeType: "tenant",
    scopeId: null,
  },
): Promise<RuleView> {
  return db.withTenant(t.tenantId, (tx) =>
    rulesRepo.insertRule(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: t.tenantId,
      ...scope,
      title,
      description: `Descrição de ${title}.`,
      category: "compliance",
      severity: "blocker",
      createdBy: t.userId,
    }),
  );
}

const check = (t: Tenant, judge: FakeRuleConsistencyJudge, ruleId: string) =>
  checkRuleConsistency({ db, judge }, { tenantId: t.tenantId, ruleId });

const openFindings = (t: Tenant, ruleIds: string[]) =>
  db.withTenant(t.tenantId, (tx) => consistencyFindingsRepo.listOpenFindingsForRules(tx, ruleIds));
const usage = (t: Tenant) => db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));
const reload = async (t: Tenant, ruleId: string) =>
  (await db.withTenant(t.tenantId, (tx) => rulesRepo.findRule(tx, ruleId)))!;

describe("checkRuleConsistency", () => {
  it("par em conflito: grava o achado com as duas versões atuais e o consumo", async () => {
    const t = await createTenant();
    const cpf = await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    await createRule(t, "Migrações precisam ser reversíveis");
    const judge = new FakeRuleConsistencyJudge();

    const result = await check(t, judge, noPii.id);
    expect(result).toEqual({ status: "checked", version: 1, findings: 1, calls: 1 });

    const findings = await openFindings(t, [noPii.id, cpf.id]);
    expect(findings).toHaveLength(2);
    expect(findings.find((f) => f.ruleId === noPii.id)).toMatchObject({
      otherRuleId: cpf.id,
      otherRuleTitle: CPF,
      otherRuleVersion: 1,
      explanation: expect.stringMatching(/CPF/),
    });

    const records = await usage(t);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      operation: "consistency_check",
      provider: "fake",
      model: "fake-rule-consistency",
      issueId: null,
    });
    expect(records[0]!.inputTokens).toBeGreaterThan(0);
    expect((await reload(t, noPii.id)).consistencyCheckedVersion).toBe(1);
    // A outra regra não foi a analisada: continua pendente até a vez dela.
    expect((await reload(t, cpf.id)).consistencyCheckedVersion).toBeNull();
  });

  it("o juiz recebe a regra em análise e só as outras regras ativas", async () => {
    const t = await createTenant();
    const subject = await createRule(t, NO_PII);
    const other = await createRule(t, "Outra regra");
    const archived = await createRule(t, "Arquivada");
    await db.withTenant(t.tenantId, async (tx) => {
      await rulesRepo.setRuleStatus(tx, archived.id, { from: "active", to: "archived" });
      await rulesRepo.insertSuggestedRule(tx, {
        id: uuidv7(),
        versionId: uuidv7(),
        tenantId: t.tenantId,
        scopeType: "tenant",
        scopeId: null,
        title: "Sugerida",
        description: "Ainda não vale.",
        category: "compliance",
        severity: "info",
        sourceDocumentVersionId: await documentVersion(tx, t),
      });
    });
    const judge = new FakeRuleConsistencyJudge();
    await check(t, judge, subject.id);
    expect(judge.calls).toHaveLength(1);
    expect(judge.calls[0]!.subject).toMatchObject({
      ruleVersionId: subject.currentVersionId,
      title: NO_PII,
      category: "compliance",
      severity: "blocker",
    });
    expect(judge.calls[0]!.candidates.map((c) => c.ruleVersionId)).toEqual([
      other.currentVersionId,
    ]);
  });

  it("segunda execução para a mesma versão não chama o juiz", async () => {
    const t = await createTenant();
    await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    const judge = new FakeRuleConsistencyJudge();
    await check(t, judge, noPii.id);
    const again = await check(t, judge, noPii.id);
    expect(again).toEqual({ status: "skipped", reason: "already_checked" });
    expect(judge.calls).toHaveLength(1);
    expect(await openFindings(t, [noPii.id])).toHaveLength(1);
    expect(await usage(t)).toHaveLength(1);
  });

  it("regra não ativa ou inexistente não chama o juiz", async () => {
    const t = await createTenant();
    await createRule(t, CPF);
    const archived = await createRule(t, NO_PII);
    await db.withTenant(t.tenantId, (tx) =>
      rulesRepo.setRuleStatus(tx, archived.id, { from: "active", to: "archived" }),
    );
    const judge = new FakeRuleConsistencyJudge();
    expect(await check(t, judge, archived.id)).toEqual({ status: "skipped", reason: "not_active" });
    expect(await check(t, judge, uuidv7())).toEqual({ status: "skipped", reason: "not_active" });
    expect(judge.calls).toHaveLength(0);
    expect(await usage(t)).toHaveLength(0);
  });

  it("sem candidatas: marca a versão como conferida sem chamar o juiz", async () => {
    const t = await createTenant();
    const only = await createRule(t, NO_PII);
    const judge = new FakeRuleConsistencyJudge();
    expect(await check(t, judge, only.id)).toEqual({
      status: "checked",
      version: 1,
      findings: 0,
      calls: 0,
    });
    expect(judge.calls).toHaveLength(0);
    expect((await reload(t, only.id)).consistencyCheckedVersion).toBe(1);
  });

  it("só compara regras que podem valer juntas para um mesmo repositório", async () => {
    const t = await createTenant();
    const pagamentos = await project(t, "Pagamentos");
    const checkout = await project(t, "Checkout");
    const web = await repository(t, pagamentos, `acme/web-${uuidv7().slice(-6)}`);
    const payments = await repository(t, pagamentos, `acme/payments-${uuidv7().slice(-6)}`);
    const ofTenant = await createRule(t, "Regra de tenant");
    const ofPagamentos = await createRule(t, NO_PII, { scopeType: "project", scopeId: pagamentos });
    const ofCheckout = await createRule(t, CPF, { scopeType: "project", scopeId: checkout });
    const ofWeb = await createRule(t, "Regra de acme/web", {
      scopeType: "repository",
      scopeId: web,
    });
    await createRule(t, "Regra de acme/payments", { scopeType: "repository", scopeId: payments });

    const judge = new FakeRuleConsistencyJudge();
    // Projeto Pagamentos × tenant e repositórios dele; nunca o projeto Checkout (apesar do par conflitante).
    const result = await check(t, judge, ofPagamentos.id);
    expect(result).toMatchObject({ status: "checked", findings: 0 });
    const candidates = judge.calls[0]!.candidates.map((c) => c.title).sort();
    expect(candidates).toEqual(["Regra de acme/payments", "Regra de acme/web", "Regra de tenant"]);
    expect(await openFindings(t, [ofPagamentos.id, ofCheckout.id])).toEqual([]);

    // Repositório × tenant e o projeto dele; não o outro repositório do mesmo projeto.
    await check(t, judge, ofWeb.id);
    expect(judge.calls[1]!.candidates.map((c) => c.ruleVersionId).sort()).toEqual(
      [ofTenant.currentVersionId, ofPagamentos.currentVersionId].sort(),
    );
  });

  it("mais candidatas que o lote viram duas chamadas e dois registros de consumo", async () => {
    const t = await createTenant();
    const subject = await createRule(t, NO_PII);
    for (let i = 0; i < RULE_CONSISTENCY_BATCH_SIZE; i += 1) await createRule(t, `Regra ${i}`);
    await createRule(t, CPF);
    const judge = new FakeRuleConsistencyJudge();
    const result = await check(t, judge, subject.id);
    expect(result).toEqual({ status: "checked", version: 1, findings: 1, calls: 2 });
    expect(judge.calls.map((c) => c.candidates.length)).toEqual([RULE_CONSISTENCY_BATCH_SIZE, 1]);
    expect(await usage(t)).toHaveLength(2);
  });

  it("falha do juiz sem resposta (rede, API fora) não grava nada, não conta falha e deixa a versão pendente", async () => {
    const t = await createTenant();
    await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    const judge = new FakeRuleConsistencyJudge();
    judge.failNext(new Error("Claude API fora do ar"));
    await expect(check(t, judge, noPii.id)).rejects.toThrow("Claude API fora do ar");
    expect(await openFindings(t, [noPii.id])).toEqual([]);
    expect(await usage(t)).toEqual([]);
    expect((await reload(t, noPii.id)).consistencyCheckedVersion).toBeNull();
    expect((await reload(t, noPii.id)).consistencyFailures).toBe(0);
    // A nova tentativa (retry do job) conclui a checagem.
    expect(await check(t, judge, noPii.id)).toMatchObject({ status: "checked", findings: 1 });
  });

  it("a regra ganhou versão durante o julgamento: grava o consumo, não o achado", async () => {
    const t = await createTenant();
    await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    const judge = new FakeRuleConsistencyJudge();
    const original = judge.judge.bind(judge);
    judge.judge = async (input) => {
      const verdict = await original(input);
      await db.withTenant(t.tenantId, (tx) =>
        rulesRepo.addRuleVersion(tx, noPii.id, {
          versionId: uuidv7(),
          title: NO_PII,
          description: "Mudou durante a checagem.",
          category: "compliance",
          severity: "blocker",
          createdBy: t.userId,
        }),
      );
      return verdict;
    };
    expect(await check(t, judge, noPii.id)).toEqual({ status: "skipped", reason: "stale" });
    expect(await openFindings(t, [noPii.id])).toEqual([]);
    expect(await usage(t)).toHaveLength(1);
    expect((await reload(t, noPii.id)).consistencyCheckedVersion).toBeNull();
  });
});

describe("checkRuleConsistency: consumo e falhas do modelo", () => {
  /** Resposta descartada pelo adapter: cobrada, com o consumo junto (como a Claude API real). */
  const refusal = () => (input: Parameters<typeof fakeUsage>[0]) =>
    new AiOutputError("refusal", "O modelo recusou a checagem de consistência.", [
      fakeUsage(input, 3),
    ]);

  it("o 2º lote falha: grava o consumo do 1º e o da resposta descartada, sem achado", async () => {
    const t = await createTenant();
    const subject = await createRule(t, NO_PII);
    await createRule(t, CPF);
    for (let i = 0; i < RULE_CONSISTENCY_BATCH_SIZE; i += 1) await createRule(t, `Regra ${i}`);
    const judge = new FakeRuleConsistencyJudge();
    judge.failNext(refusal(), { successesBefore: 1 });

    await expect(check(t, judge, subject.id)).rejects.toBeInstanceOf(AiOutputError);
    expect(judge.calls).toHaveLength(2);
    const records = await usage(t);
    expect(records).toHaveLength(2);
    expect(records.map((r) => r.outputTokens)).toContain(3);
    expect(await openFindings(t, [subject.id])).toEqual([]);
    const after = await reload(t, subject.id);
    expect(after.consistencyCheckedVersion).toBeNull();
    expect(after.consistencyFailures).toBe(1);
  });

  it("resposta inutilizável soma falha; no teto, desiste sem chamar o juiz até a regra ganhar versão", async () => {
    const t = await createTenant();
    await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    const judge = new FakeRuleConsistencyJudge();
    const onGaveUp = vi.fn();
    const run = () =>
      checkRuleConsistency({ db, judge, onGaveUp }, { tenantId: t.tenantId, ruleId: noPii.id });

    for (let attempt = 1; attempt <= RULE_CONSISTENCY_MAX_FAILURES; attempt += 1) {
      judge.failNext(refusal());
      await expect(run()).rejects.toBeInstanceOf(AiOutputError);
      expect((await reload(t, noPii.id)).consistencyFailures).toBe(attempt);
    }
    expect(onGaveUp).toHaveBeenCalledTimes(1);
    expect(onGaveUp).toHaveBeenCalledWith({
      tenantId: t.tenantId,
      ruleId: noPii.id,
      version: 1,
      failures: RULE_CONSISTENCY_MAX_FAILURES,
    });
    // Toda resposta descartada foi registrada.
    expect(await usage(t)).toHaveLength(RULE_CONSISTENCY_MAX_FAILURES);

    const calls = judge.calls.length;
    expect(await run()).toEqual({ status: "skipped", reason: "gave_up" });
    expect(judge.calls).toHaveLength(calls);

    // Versão nova recomeça a contagem e volta a ser conferida.
    await db.withTenant(t.tenantId, (tx) =>
      rulesRepo.addRuleVersion(tx, noPii.id, {
        versionId: uuidv7(),
        title: NO_PII,
        description: "Texto revisto.",
        category: "compliance",
        severity: "blocker",
        createdBy: t.userId,
      }),
    );
    expect((await reload(t, noPii.id)).consistencyFailures).toBe(0);
    expect(await run()).toMatchObject({ status: "checked", version: 2, findings: 1 });
  });

  it("falha ao gravar o consumo depois de um erro do juiz: os dois erros sobem", async () => {
    const t = await createTenant();
    await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    const judge = new FakeRuleConsistencyJudge();
    judge.failNext(refusal());
    const broken: DbClient = {
      ...db,
      withTenant: (async (tenantId, fn) => {
        // A leitura inicial passa; a gravação do consumo falha.
        if (judge.calls.length > 0) throw new Error("banco fora");
        return db.withTenant(tenantId, fn);
      }) as DbClient["withTenant"],
    };
    const error = await checkRuleConsistency(
      { db: broken, judge },
      { tenantId: t.tenantId, ruleId: noPii.id },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AggregateError);
    const errors = (error as AggregateError).errors;
    expect(errors[0]).toBeInstanceOf(AiOutputError);
    expect((errors[1] as Error).message).toBe("banco fora");
  });

  it("candidata arquivada durante o julgamento: o par não vira achado", async () => {
    const t = await createTenant();
    const cpf = await createRule(t, CPF);
    const noPii = await createRule(t, NO_PII);
    const judge = new FakeRuleConsistencyJudge();
    const original = judge.judge.bind(judge);
    judge.judge = async (input) => {
      const verdict = await original(input);
      await db.withTenant(t.tenantId, (tx) =>
        rulesRepo.setRuleStatus(tx, cpf.id, { from: "active", to: "archived" }),
      );
      return verdict;
    };
    expect(await check(t, judge, noPii.id)).toEqual({
      status: "checked",
      version: 1,
      findings: 0,
      calls: 1,
    });
    expect(await openFindings(t, [noPii.id, cpf.id])).toEqual([]);
    expect((await reload(t, noPii.id)).consistencyCheckedVersion).toBe(1);
  });

  it("regra de projeto arquivado continua entre as candidatas (Q3)", async () => {
    const t = await createTenant();
    const pagamentos = await project(t, "Pagamentos");
    const ofProject = await createRule(t, CPF, { scopeType: "project", scopeId: pagamentos });
    await db.withTenant(t.tenantId, (tx) =>
      projectsRepo.updateProject(tx, pagamentos, { archivedAt: new Date() }),
    );
    const subject = await createRule(t, NO_PII);
    const judge = new FakeRuleConsistencyJudge();
    expect(await check(t, judge, subject.id)).toMatchObject({ status: "checked", findings: 1 });
    expect(judge.calls[0]!.candidates.map((c) => c.ruleVersionId)).toEqual([
      ofProject.currentVersionId,
    ]);
  });
});

describe("EXAMPLE_RULES (regras de exemplo do documento de visão)", () => {
  it("as três regras, no escopo do tenant", () => {
    expect(EXAMPLE_RULES.map((r) => [r.title, r.category, r.severity])).toEqual([
      ["Nunca registrar dados pessoais em logs", "compliance", "blocker"],
      ["Toda rota pública exige autenticação", "security", "blocker"],
      ["Migrações precisam ser reversíveis", "architecture", "warning"],
    ]);
    for (const rule of EXAMPLE_RULES) expect(rule.description.length).toBeGreaterThan(20);
  });
});
