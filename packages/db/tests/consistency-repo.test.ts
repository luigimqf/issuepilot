// Achados de consistência, consumo de IA e pendências da checagem (feature 005) contra Postgres real.
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  aiUsageRepo,
  consistencyFindingsRepo,
  createDbClient,
  identityRepo,
  knowledgeRepo,
  rulesRepo,
  type DbClient,
} from "../src/index.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

let client: DbClient;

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

/**
 * Espera até alguma conexão do banco de teste estar parada numa trava executando um comando que casa com
 * `queryLike` (padrão do `ILIKE`). Falha depois de 10 s.
 */
async function waitForLockWait(queryLike: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    // Pelo papel da aplicação (o mesmo das conexões observadas): só assim o `pg_stat_activity` mostra o comando.
    const rows = await client.withTenant(randomUUID(), (tx) =>
      tx.execute(rawSql`
        select 1 from pg_stat_activity
        where datname = current_database() and state = 'active' and wait_event_type = 'Lock'
          and query ilike ${queryLike}`),
    );
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Nenhuma conexão esperando trava em "${queryLike}" depois de 10 s.`);
}

/** Teto de falhas usado nos testes (o worker passa `RULE_CONSISTENCY_MAX_FAILURES`). */
const MAX_FAILURES = 6;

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

function createRule(t: Tenant, title: string) {
  return client.withTenant(t.tenantId, (tx) =>
    rulesRepo.insertRule(tx, {
      id: randomUUID(),
      versionId: randomUUID(),
      tenantId: t.tenantId,
      scopeType: "tenant",
      scopeId: null,
      title,
      description: "Descrição.",
      category: "compliance",
      severity: "blocker",
      createdBy: t.userId,
    }),
  );
}

const finding = (t: Tenant, versionIds: string[], explanation = "As duas se contradizem.") =>
  client.withTenant(t.tenantId, (tx) =>
    consistencyFindingsRepo.insertFinding(tx, {
      id: randomUUID(),
      tenantId: t.tenantId,
      kind: "rule_rule",
      ruleVersionIds: versionIds,
      explanation,
    }),
  );

const openFor = (t: Tenant, ruleIds: string[]) =>
  client.withTenant(t.tenantId, (tx) =>
    consistencyFindingsRepo.listOpenFindingsForRules(tx, ruleIds),
  );

beforeAll(() => {
  client = createDbClient(requiredEnv("DATABASE_URL"), { max: 4 });
});

afterAll(async () => {
  await client.close();
});

describe("consistencyFindingsRepo", () => {
  it("grava o par em ordem e não duplica achado aberto (em qualquer ordem)", async () => {
    const t = await createTenant();
    const a = await createRule(t, "Logs devem incluir o CPF para rastreio");
    const b = await createRule(t, "Nunca registrar dados pessoais em logs");
    expect(await finding(t, [b.currentVersionId, a.currentVersionId])).toBe(true);
    expect(await finding(t, [a.currentVersionId, b.currentVersionId])).toBe(false);
    const open = await openFor(t, [a.id]);
    expect(open).toHaveLength(1);
    const stored = await client.withTenant(t.tenantId, (tx) =>
      tx.execute(rawSql`select rule_version_ids::text[] as ids from consistency_findings`),
    );
    const ids = (stored as unknown as Array<{ ids: string[] }>)[0]!.ids;
    expect(ids).toEqual([a.currentVersionId, b.currentVersionId].sort());
  });

  it("lista o achado nas duas regras, com título e versão da outra", async () => {
    const t = await createTenant();
    const a = await createRule(t, "Logs devem incluir o CPF para rastreio");
    const b = await createRule(t, "Nunca registrar dados pessoais em logs");
    await createRule(t, "Sem relação");
    await finding(t, [a.currentVersionId, b.currentVersionId], "Uma exige o CPF; a outra proíbe.");
    const open = await openFor(t, [a.id, b.id]);
    expect(open).toHaveLength(2);
    const ofA = open.find((f) => f.ruleId === a.id)!;
    const ofB = open.find((f) => f.ruleId === b.id)!;
    expect(ofA).toMatchObject({
      otherRuleId: b.id,
      otherRuleTitle: "Nunca registrar dados pessoais em logs",
      otherRuleVersion: 1,
      otherScopeType: "tenant",
      otherScopeId: null,
      otherProjectId: null,
      explanation: "Uma exige o CPF; a outra proíbe.",
    });
    expect(ofB).toMatchObject({
      otherRuleId: a.id,
      otherRuleTitle: "Logs devem incluir o CPF para rastreio",
    });
    expect(ofA.findingId).toBe(ofB.findingId);
    expect(ofA.createdAt).toBeInstanceOf(Date);
    expect(await openFor(t, [])).toEqual([]);
  });

  it("resolver marca só os achados abertos que citam versões da regra", async () => {
    const t = await createTenant();
    const a = await createRule(t, "A");
    const b = await createRule(t, "B");
    const c = await createRule(t, "C");
    const d = await createRule(t, "D");
    await finding(t, [a.currentVersionId, b.currentVersionId]);
    await finding(t, [c.currentVersionId, d.currentVersionId]);
    const resolved = await client.withTenant(t.tenantId, (tx) =>
      consistencyFindingsRepo.resolveFindingsForRule(tx, a.id),
    );
    expect(resolved).toBe(1);
    expect(await openFor(t, [a.id, b.id])).toEqual([]);
    expect(await openFor(t, [c.id, d.id])).toHaveLength(2);
    // Resolvido, o mesmo par pode ser gravado de novo.
    expect(await finding(t, [a.currentVersionId, b.currentVersionId])).toBe(true);
  });

  it("o aviso cita a versão gravada no achado, mesmo depois de a outra regra ganhar versão", async () => {
    const t = await createTenant();
    const a = await createRule(t, "A");
    const b = await createRule(t, "B");
    await finding(t, [a.currentVersionId, b.currentVersionId]);
    await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.addRuleVersion(tx, b.id, {
        versionId: randomUUID(),
        title: "B revisada",
        description: "Descrição.",
        category: "compliance",
        severity: "blocker",
        createdBy: t.userId,
      }),
    );
    const [ofA] = await openFor(t, [a.id]);
    expect(ofA).toMatchObject({ otherRuleTitle: "B", otherRuleVersion: 1 });
  });
});

describe("pendências da checagem de consistência", () => {
  it("só regra ativa com versão conferida atrás da atual", async () => {
    const t = await createTenant();
    const pending = await createRule(t, "Pendente");
    const checked = await createRule(t, "Conferida");
    const archived = await createRule(t, "Arquivada");
    const stale = await createRule(t, "Conferida na versão anterior");
    await client.withTenant(t.tenantId, async (tx) => {
      await rulesRepo.markConsistencyChecked(tx, checked.id, 1);
      await rulesRepo.setRuleStatus(tx, archived.id, { from: "active", to: "archived" });
      await rulesRepo.markConsistencyChecked(tx, stale.id, 1);
      await rulesRepo.addRuleVersion(tx, stale.id, {
        versionId: randomUUID(),
        title: "Conferida na versão anterior",
        description: "Mudou.",
        category: "compliance",
        severity: "blocker",
        createdBy: t.userId,
      });
    });
    const rows = await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.listRulesPendingConsistency(tx, MAX_FAILURES),
    );
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual({ ruleId: pending.id, version: 1 });
    expect(rows).toContainEqual({ ruleId: stale.id, version: 2 });
  });

  it("markConsistencyChecked não volta a versão conferida", async () => {
    const t = await createTenant();
    const rule = await createRule(t, "Regra");
    await client.withTenant(t.tenantId, async (tx) => {
      await rulesRepo.markConsistencyChecked(tx, rule.id, 3);
      await rulesRepo.markConsistencyChecked(tx, rule.id, 2);
    });
    const found = await client.withTenant(t.tenantId, (tx) => rulesRepo.findRule(tx, rule.id));
    expect(found!.consistencyCheckedVersion).toBe(3);
  });

  it("o lookup sem tenant devolve só os tenants com pendência", async () => {
    const withPending = await createTenant();
    const allChecked = await createTenant();
    await createRule(withPending, "Pendente");
    const rule = await createRule(allChecked, "Conferida");
    await client.withTenant(allChecked.tenantId, (tx) =>
      rulesRepo.markConsistencyChecked(tx, rule.id, 1),
    );
    const tenants = await client.listTenantsWithPendingRuleConsistency(MAX_FAILURES);
    expect(tenants).toContain(withPending.tenantId);
    expect(tenants).not.toContain(allChecked.tenantId);
    expect(tenants.every((id) => typeof id === "string")).toBe(true);
  });

  it("recordConsistencyFailure soma falhas da versão atual; o teto tira a regra das pendências", async () => {
    const t = await createTenant();
    const capped = await createRule(t, "Recusada sempre");
    const pending = await createRule(t, "Pendente");
    const counts = await client.withTenant(t.tenantId, async (tx) => {
      const seen: Array<number | null> = [];
      for (let i = 0; i < MAX_FAILURES; i += 1) {
        seen.push(await rulesRepo.recordConsistencyFailure(tx, capped.id, 1));
      }
      // Versão que não é a atual: nada muda.
      seen.push(await rulesRepo.recordConsistencyFailure(tx, capped.id, 7));
      return seen;
    });
    expect(counts).toEqual([1, 2, 3, 4, 5, 6, null]);
    const rows = await client.withTenant(t.tenantId, (tx) =>
      rulesRepo.listRulesPendingConsistency(tx, MAX_FAILURES),
    );
    expect(rows).toEqual([{ ruleId: pending.id, version: 1 }]);

    // Tenant só com a regra no teto sai do lookup sem tenant.
    const onlyCapped = await createTenant();
    const rule = await createRule(onlyCapped, "Recusada sempre");
    await client.withTenant(onlyCapped.tenantId, async (tx) => {
      for (let i = 0; i < MAX_FAILURES; i += 1) {
        await rulesRepo.recordConsistencyFailure(tx, rule.id, 1);
      }
    });
    const tenants = await client.listTenantsWithPendingRuleConsistency(MAX_FAILURES);
    expect(tenants).toContain(t.tenantId);
    expect(tenants).not.toContain(onlyCapped.tenantId);
  });

  it("versão nova, aprovação e checagem concluída zeram as falhas", async () => {
    const t = await createTenant();
    const edited = await createRule(t, "Editada");
    const checked = await createRule(t, "Conferida");
    const failures = (id: string) =>
      client.withTenant(
        t.tenantId,
        async (tx) => (await rulesRepo.findRule(tx, id))!.consistencyFailures,
      );
    await client.withTenant(t.tenantId, async (tx) => {
      await rulesRepo.recordConsistencyFailure(tx, edited.id, 1);
      await rulesRepo.recordConsistencyFailure(tx, checked.id, 1);
      await rulesRepo.addRuleVersion(tx, edited.id, {
        versionId: randomUUID(),
        title: "Editada",
        description: "Mudou.",
        category: "compliance",
        severity: "blocker",
        createdBy: t.userId,
      });
      await rulesRepo.markConsistencyChecked(tx, checked.id, 1);
    });
    expect(await failures(edited.id)).toBe(0);
    expect(await failures(checked.id)).toBe(0);

    const source = await documentVersion(t);
    const suggested = await client.withTenant(t.tenantId, async (tx) => {
      const rule = await rulesRepo.insertSuggestedRule(tx, {
        id: randomUUID(),
        versionId: randomUUID(),
        tenantId: t.tenantId,
        scopeType: "tenant",
        scopeId: null,
        title: "Sugerida",
        description: "Da IA.",
        category: "compliance",
        severity: "info",
        sourceDocumentVersionId: source.versionId,
      });
      await rulesRepo.recordConsistencyFailure(tx, rule.id, 1);
      await rulesRepo.setRuleStatus(tx, rule.id, {
        from: "suggested",
        to: "active",
        approvedBy: t.userId,
      });
      return rule;
    });
    expect(await failures(suggested.id)).toBe(0);
  });

  it("lockRulesForShare: a edição concorrente espera o commit e resolve o achado gravado sob a trava", async () => {
    const t = await createTenant();
    const a = await createRule(t, "Regra A");
    const b = await createRule(t, "Regra B");
    let releaseWorker!: () => void;
    const workerMayCommit = new Promise<void>((resolve) => (releaseWorker = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));

    // "Worker": trava as duas regras, grava o achado e só termina quando liberado.
    const worker = client.withTenant(t.tenantId, async (tx) => {
      await rulesRepo.lockRulesForShare(tx, [b.id, a.id]);
      await consistencyFindingsRepo.insertFinding(tx, {
        id: randomUUID(),
        tenantId: t.tenantId,
        kind: "rule_rule",
        ruleVersionIds: [a.currentVersionId, b.currentVersionId],
        explanation: "As duas se contradizem.",
      });
      locked();
      await workerMayCommit;
    });
    await lockTaken;

    // "PATCH": a versão nova espera a trava; depois do commit do worker, enxerga e resolve o achado.
    let editDone = false;
    const edit = client
      .withTenant(t.tenantId, async (tx) => {
        await rulesRepo.addRuleVersion(tx, a.id, {
          versionId: randomUUID(),
          title: "Regra A",
          description: "Mudou.",
          category: "compliance",
          severity: "blocker",
          createdBy: t.userId,
        });
        return consistencyFindingsRepo.resolveFindingsForRule(tx, a.id);
      })
      .finally(() => {
        editDone = true;
      });
    // Espera o UPDATE da edição ficar parado na trava (em vez de um tempo fixo) e confere que não terminou.
    await waitForLockWait('update "rules"%');
    expect(editDone).toBe(false);

    releaseWorker();
    await worker;
    expect(await edit).toBe(1);
    const open = await client.withTenant(t.tenantId, (tx) =>
      consistencyFindingsRepo.listOpenFindingsForRules(tx, [a.id, b.id]),
    );
    expect(open).toEqual([]);
  });
});

describe("aiUsageRepo", () => {
  it("grava o consumo da operação", async () => {
    const t = await createTenant();
    await client.withTenant(t.tenantId, (tx) =>
      aiUsageRepo.insertAiUsage(tx, {
        id: randomUUID(),
        tenantId: t.tenantId,
        operation: "consistency_check",
        provider: "anthropic",
        model: "modelo-de-teste",
        inputTokens: 1200,
        outputTokens: 80,
      }),
    );
    const rows = await client.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      operation: "consistency_check",
      provider: "anthropic",
      model: "modelo-de-teste",
      inputTokens: 1200,
      outputTokens: 80,
      issueId: null,
    });
  });
});
