// Sugestão de regras a partir de documento indexado (feature 006) contra Postgres real, com o sugeridor fake.
import {
  AiOutputError,
  FakeRuleSuggester,
  fakeSuggestionUsage,
  RULE_SUGGESTION_CATEGORIES,
  RULE_SUGGESTION_SEVERITIES,
  type RuleSuggester,
  type SuggestedRule,
} from "@issue-pilot/ai";
import {
  aiUsageRepo,
  createDbClient,
  enterTenant,
  eventsRepo,
  identityRepo,
  knowledgeRepo,
  projectsRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type KnowledgeDocumentView,
} from "@issue-pilot/db";
import {
  RULE_CATEGORIES,
  RULE_SEVERITIES,
  RULE_SUGGESTIONS_PER_VERSION,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { suggestRulesFromDocument } from "../src/index.js";
import { documentTextFromChunks } from "../src/suggestion.js";

let db: DbClient;

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 3 });
});
afterAll(async () => {
  await db.close();
});

const NO_PII = "Nunca registrar dados pessoais em logs";
const LGPD_TEXT = "É proibido registrar dados pessoais em logs. Nenhum sistema pode logar CPF.";

type Tenant = { tenantId: string; userId: string };

async function createTenant(): Promise<Tenant> {
  const tenantId = uuidv7();
  const userId = uuidv7();
  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: tenantId,
      name: "Sugestões",
      slug: `sugestoes-${tenantId.slice(-12)}`,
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

type DocSeed = Partial<{
  docType: "compliance" | "business_rules" | "architecture" | "code_guide" | "glossary";
  scopeType: "tenant" | "project" | "repository";
  scopeId: string | null;
  text: string;
}>;

const embedding = () => {
  const vector = new Array<number>(1024).fill(0);
  vector[1] = 1;
  return vector;
};

async function indexVersion(t: Tenant, versionId: string, text: string) {
  await db.withTenant(t.tenantId, async (tx) => {
    await knowledgeRepo.claimVersionForIngestion(tx, versionId, new Date(0));
    await knowledgeRepo.markVersionIndexed(tx, versionId, [
      { id: uuidv7(), ordinal: 0, heading: null, content: text, embedding: embedding() },
    ]);
  });
}

const file = {
  fileName: "politica-lgpd.pdf",
  mimeType: "application/pdf",
  sizeBytes: 1450,
  sha256: "a".repeat(64),
};

/** Documento com a versão 1 indexada (um trecho com o texto dado). */
async function indexedDocument(t: Tenant, seed: DocSeed = {}): Promise<KnowledgeDocumentView> {
  const doc = await db.withTenant(t.tenantId, (tx) =>
    knowledgeRepo.insertDocument(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: t.tenantId,
      title: "politica-lgpd.pdf",
      docType: seed.docType ?? "compliance",
      scopeType: seed.scopeType ?? "tenant",
      scopeId: seed.scopeId ?? null,
      uploadedBy: t.userId,
      file,
    }),
  );
  await indexVersion(t, doc.versions[0]!.id, seed.text ?? LGPD_TEXT);
  return doc;
}

async function newIndexedVersion(t: Tenant, doc: KnowledgeDocumentView, text = LGPD_TEXT) {
  const updated = await db.withTenant(t.tenantId, (tx) =>
    knowledgeRepo.addDocumentVersion(tx, doc.id, {
      versionId: uuidv7(),
      uploadedBy: t.userId,
      file,
    }),
  );
  const versionId = updated!.versions[0]!.id;
  await indexVersion(t, versionId, text);
  return versionId;
}

const suggest = (
  t: Tenant,
  versionId: string,
  suggester: RuleSuggester = new FakeRuleSuggester(),
) => suggestRulesFromDocument({ db, suggester }, { tenantId: t.tenantId, versionId });

const rulesOf = async (t: Tenant) =>
  (
    await db.withTenant(t.tenantId, (tx) =>
      rulesRepo.listRules(tx, { projectIds: null, page: 1, pageSize: 100 }),
    )
  ).rows;
const usage = (t: Tenant) => db.withTenant(t.tenantId, (tx) => aiUsageRepo.listAiUsage(tx));
const suggestedAt = async (t: Tenant, versionId: string) =>
  (await db.withTenant(t.tenantId, (tx) => knowledgeRepo.findVersion(tx, versionId)))!.version
    .rulesSuggestedAt;

const candidate = (title: string, extra: Partial<SuggestedRule> = {}): SuggestedRule => ({
  title,
  description: `Descrição de ${title}.`,
  category: "compliance",
  severity: "warning",
  ...extra,
});

describe("catálogos", () => {
  it("categorias e severidades do sugeridor são as do domínio", () => {
    expect([...RULE_SUGGESTION_CATEGORIES]).toEqual([...RULE_CATEGORIES]);
    expect([...RULE_SUGGESTION_SEVERITIES]).toEqual([...RULE_SEVERITIES]);
  });
});

describe("documentTextFromChunks (texto enviado ao modelo)", () => {
  const a = "Dados pessoais são nome, CPF, e-mail e telefone de clientes e funcionários.";
  const b = "É proibido registrar dados pessoais em logs, inclusive em logs de depuração locais.";
  const c = "Os logs guardam só identificadores opacos, como o id interno do cliente.";
  // Como o chunking monta o pedaço seguinte de uma seção longa: título repetido, fim do anterior, quebra.
  const tailOfB = b.slice(b.indexOf("inclusive"));

  it("tira o título repetido e a sobreposição dos pedaços seguintes da mesma seção", () => {
    const text = documentTextFromChunks([
      { heading: "Logs", content: `## Logs\n\n${a}\n\n${b}` },
      { heading: "Logs", content: `## Logs\n\n${tailOfB}\n\n${c}` },
      { heading: "Retenção", content: "## Retenção\n\nLogs são apagados em 30 dias." },
    ]);
    expect(text).toBe(
      `## Logs\n\n${a}\n\n${b}\n\n${c}\n\n## Retenção\n\nLogs são apagados em 30 dias.`,
    );
  });

  it("PDF (sem título): só a sobreposição sai", () => {
    expect(
      documentTextFromChunks([
        { heading: null, content: `${a}\n${b}` },
        { heading: null, content: `${tailOfB}\n\n${c}` },
      ]),
    ).toBe(`${a}\n${b}\n\n${c}`);
  });

  it("coincidência curta e seções diferentes não são cortadas", () => {
    expect(
      documentTextFromChunks([
        { heading: null, content: "Pode logar CPF? Não." },
        { heading: null, content: "Não.\n\nNunca em produção." },
        { heading: "Outra", content: `## Outra\n\nNunca em produção.\n\n${c}` },
      ]),
    ).toBe(
      `Pode logar CPF? Não.\n\nNão.\n\nNunca em produção.\n\n## Outra\n\nNunca em produção.\n\n${c}`,
    );
  });
});

describe("suggestRulesFromDocument", () => {
  it("grava a sugerida com origem, escopo do documento e evento com ator system; registra o consumo", async () => {
    const t = await createTenant();
    const doc = await indexedDocument(t);
    const versionId = doc.versions[0]!.id;
    const suggester = new FakeRuleSuggester();

    const result = await suggest(t, versionId, suggester);
    expect(result).toEqual({ status: "suggested", rules: 1 });
    expect(suggester.calls).toEqual([{ docType: "compliance", text: LGPD_TEXT }]);

    const [rule] = await rulesOf(t);
    expect(rule).toMatchObject({
      status: "suggested",
      title: NO_PII,
      category: "compliance",
      severity: "blocker",
      scopeType: "tenant",
      scopeId: null,
      sourceDocumentVersionId: versionId,
      sourceDocument: { documentId: doc.id, title: "politica-lgpd.pdf", version: 1 },
      approvedBy: null,
    });
    const events = await db.withTenant(t.tenantId, (tx) =>
      eventsRepo.listEventsByType(tx, "rule.version_created"),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: "system",
      actorId: null,
      ruleVersionIds: [rule!.currentVersionId],
    });
    expect(events[0]!.payload).toMatchObject({
      ruleId: rule!.id,
      status: "suggested",
      source: "document",
      documentId: doc.id,
      documentVersionId: versionId,
    });
    expect(JSON.stringify(events[0]!.payload)).not.toContain(NO_PII);

    const records = await usage(t);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ operation: "rule_suggestion", provider: "fake" });
    expect(await suggestedAt(t, versionId)).toBeInstanceOf(Date);
  });

  it("a sugerida herda o escopo de projeto e de repositório do documento", async () => {
    const t = await createTenant();
    const projectId = uuidv7();
    const repositoryId = uuidv7();
    await db.withTenant(t.tenantId, async (tx) => {
      await projectsRepo.insertProject(tx, {
        id: projectId,
        tenantId: t.tenantId,
        name: "Pagamentos",
      });
      await repositoriesRepo.insertRepository(tx, {
        id: repositoryId,
        tenantId: t.tenantId,
        projectId,
        provider: "github",
        externalId: uuidv7(),
        fullName: "acme/payments",
        defaultBranch: "main",
      });
    });
    const ofProject = await indexedDocument(t, { scopeType: "project", scopeId: projectId });
    const ofRepo = await indexedDocument(t, { scopeType: "repository", scopeId: repositoryId });
    await suggest(t, ofProject.versions[0]!.id);
    await suggest(t, ofRepo.versions[0]!.id);
    const rules = await rulesOf(t);
    expect(rules.map((r) => [r.scopeType, r.scopeId, r.projectId]).sort()).toEqual(
      [
        ["project", projectId, projectId],
        ["repository", repositoryId, projectId],
      ].sort(),
    );
    const events = await db.withTenant(t.tenantId, (tx) =>
      eventsRepo.listEventsByType(tx, "rule.version_created"),
    );
    expect(events.map((e) => e.projectId)).toEqual([projectId, projectId]);
  });

  it("segunda execução não chama a IA nem repete regra", async () => {
    const t = await createTenant();
    const doc = await indexedDocument(t);
    const suggester = new FakeRuleSuggester();
    await suggest(t, doc.versions[0]!.id, suggester);
    expect(await suggest(t, doc.versions[0]!.id, suggester)).toEqual({
      status: "skipped",
      reason: "already_suggested",
    });
    expect(suggester.calls).toHaveLength(1);
    expect(await rulesOf(t)).toHaveLength(1);
  });

  it("versão nova pula título que já veio do documento, em qualquer status, sem diferenciar maiúsculas e acentos", async () => {
    const t = await createTenant();
    const doc = await indexedDocument(t);
    await suggest(t, doc.versions[0]!.id);
    const [first] = await rulesOf(t);
    await db.withTenant(t.tenantId, (tx) =>
      rulesRepo.setRuleStatus(tx, first!.id, { from: "suggested", to: "rejected" }),
    );

    const v2 = await newIndexedVersion(t, doc);
    const suggester = new FakeRuleSuggester();
    suggester.suggestNext([
      candidate("NUNCA REGISTRAR DADOS PESSOAIS  EM LOGS"),
      candidate("Pedidos de exclusão em até 15 dias"),
      candidate("Pedidos de exclusao em ate 15 dias"),
    ]);
    expect(await suggest(t, v2, suggester)).toEqual({ status: "suggested", rules: 1 });
    const rules = await rulesOf(t);
    expect(rules.map((r) => [r.title, r.status]).sort()).toEqual(
      [
        [NO_PII, "rejected"],
        ["Pedidos de exclusão em até 15 dias", "suggested"],
      ].sort(),
    );
    expect(rules.find((r) => r.status === "suggested")!.sourceDocument).toMatchObject({
      version: 2,
    });
  });

  it("no máximo 10 regras por versão", async () => {
    const t = await createTenant();
    const doc = await indexedDocument(t);
    const suggester = new FakeRuleSuggester();
    suggester.suggestNext(Array.from({ length: 10 }, (_, i) => candidate(`Regra número ${i + 1}`)));
    const result = await suggest(t, doc.versions[0]!.id, suggester);
    expect(result).toEqual({ status: "suggested", rules: RULE_SUGGESTIONS_PER_VERSION });
    expect(await rulesOf(t)).toHaveLength(10);
  });

  it("tipo fora da lista, versão não indexada e documento arquivado não chamam a IA", async () => {
    const t = await createTenant();
    const suggester = new FakeRuleSuggester();
    const glossary = await indexedDocument(t, { docType: "glossary" });
    expect(await suggest(t, glossary.versions[0]!.id, suggester)).toEqual({
      status: "skipped",
      reason: "not_eligible",
    });

    const pending = await db.withTenant(t.tenantId, (tx) =>
      knowledgeRepo.insertDocument(tx, {
        id: uuidv7(),
        versionId: uuidv7(),
        tenantId: t.tenantId,
        title: "pendente.pdf",
        docType: "compliance",
        scopeType: "tenant",
        scopeId: null,
        uploadedBy: t.userId,
        file,
      }),
    );
    expect(await suggest(t, pending.versions[0]!.id, suggester)).toEqual({
      status: "skipped",
      reason: "not_indexed",
    });

    const archived = await indexedDocument(t);
    await db.withTenant(t.tenantId, (tx) => knowledgeRepo.archiveDocument(tx, archived.id));
    expect(await suggest(t, archived.versions[0]!.id, suggester)).toEqual({
      status: "skipped",
      reason: "archived",
    });
    expect(await suggest(t, uuidv7(), suggester)).toEqual({
      status: "skipped",
      reason: "not_indexed",
    });

    expect(suggester.calls).toHaveLength(0);
    expect(await rulesOf(t)).toEqual([]);
  });

  it("versão que já não é a indexada do documento é pulada", async () => {
    const t = await createTenant();
    const doc = await indexedDocument(t);
    await newIndexedVersion(t, doc);
    const suggester = new FakeRuleSuggester();
    expect(await suggest(t, doc.versions[0]!.id, suggester)).toEqual({
      status: "skipped",
      reason: "superseded",
    });
    expect(suggester.calls).toHaveLength(0);
  });

  it("resposta descartada grava o consumo, encerra a versão e não cria regra", async () => {
    const t = await createTenant();
    const doc = await indexedDocument(t);
    const versionId = doc.versions[0]!.id;
    const suggester = new FakeRuleSuggester();
    suggester.failNext(
      (input) => new AiOutputError("refusal", "O modelo recusou.", [fakeSuggestionUsage(input, 5)]),
    );
    expect(await suggest(t, versionId, suggester)).toEqual({
      status: "discarded",
      reason: "refusal",
    });
    expect(await rulesOf(t)).toEqual([]);
    const records = await usage(t);
    expect(records.map((r) => [r.operation, r.outputTokens])).toEqual([["rule_suggestion", 5]]);
    expect(await suggestedAt(t, versionId)).toBeInstanceOf(Date);
    // O documento continua indexado.
    const found = await db.withTenant(t.tenantId, (tx) => knowledgeRepo.findVersion(tx, versionId));
    expect(found!.version.ingestionStatus).toBe("indexed");
  });

  it("falha sem resposta (rede, sem chave) sobe e deixa a versão pendente para nova tentativa", async () => {
    const t = await createTenant();
    const doc = await indexedDocument(t);
    const versionId = doc.versions[0]!.id;
    const suggester = new FakeRuleSuggester();
    suggester.failNext(new Error("rede fora"));
    await expect(suggest(t, versionId, suggester)).rejects.toThrow("rede fora");
    expect(await suggestedAt(t, versionId)).toBeNull();
    expect(await usage(t)).toEqual([]);

    suggester.failNext(new AiOutputError("not_configured", "sem chave"));
    await expect(suggest(t, versionId, suggester)).rejects.toBeInstanceOf(AiOutputError);
    expect(await suggestedAt(t, versionId)).toBeNull();

    expect(await suggest(t, versionId, suggester)).toEqual({ status: "suggested", rules: 1 });
  });

  it("documento de repositório já desvinculado não cria regra", async () => {
    const t = await createTenant();
    // O repositório não existe mais (o desvínculo apaga a linha); o documento ainda não foi arquivado aqui.
    const doc = await indexedDocument(t, { scopeType: "repository", scopeId: uuidv7() });
    const suggester = new FakeRuleSuggester();
    expect(await suggest(t, doc.versions[0]!.id, suggester)).toEqual({
      status: "skipped",
      reason: "repository_unlinked",
    });
    expect(suggester.calls).toHaveLength(0);
    expect(await rulesOf(t)).toEqual([]);
  });

  it("arquivamento sem commit enquanto o modelo responde: a gravação espera e não deixa sugerida pendente", async () => {
    const t = await createTenant();
    const doc = await indexedDocument(t);
    const fake = new FakeRuleSuggester();
    let archiving: Promise<void> | undefined;
    const suggester: RuleSuggester = {
      async suggest(input) {
        const result = await fake.suggest(input);
        // O arquivamento (como o do service) roda enquanto o modelo "responde" e segura o commit: a
        // gravação das sugeridas começa com ele em aberto.
        let archived!: () => void;
        const archivedSignal = new Promise<void>((resolve) => (archived = resolve));
        archiving = db.withTenant(t.tenantId, async (tx) => {
          await knowledgeRepo.archiveDocument(tx, doc.id);
          await rulesRepo.rejectSuggestedRulesOfDocument(tx, doc.id);
          archived();
          // Sem a trava no documento, a gravação das sugeridas terminaria dentro deste intervalo.
          await new Promise((resolve) => setTimeout(resolve, 300));
        });
        await archivedSignal;
        return result;
      },
    };

    const outcome = await suggest(t, doc.versions[0]!.id, suggester);
    await archiving;
    expect(outcome).toEqual({ status: "skipped", reason: "archived" });
    expect((await rulesOf(t)).filter((rule) => rule.status === "suggested")).toEqual([]);
  });

  it("sem regra candidata, a versão é encerrada com zero regras", async () => {
    const t = await createTenant();
    const doc = await indexedDocument(t, {
      docType: "architecture",
      text: "Toda listagem usa paginação por cursor.",
    });
    expect(await suggest(t, doc.versions[0]!.id)).toEqual({ status: "suggested", rules: 0 });
    expect(await suggestedAt(t, doc.versions[0]!.id)).toBeInstanceOf(Date);
    expect(await usage(t)).toHaveLength(1);
  });
});
