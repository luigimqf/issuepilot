import { describe, expect, it } from "vitest";
import {
  canManageDocumentScope,
  canReadDocumentScope,
  documentAppliesToRepository,
  KNOWLEDGE_INGEST_JOB,
  KNOWLEDGE_INGEST_JOB_OPTIONS,
  KNOWLEDGE_INGESTION_SWEEP_JOB,
  KNOWLEDGE_QUEUE,
  KNOWLEDGE_RULES_SUGGEST_JOB,
  knowledgeIngestJobId,
  knowledgeRulesSuggestJobId,
  searchScopesFor,
  type EffectivePermission,
  type ResolvedScope,
  type RuleScope,
} from "../src/index.js";

const PAGAMENTOS = "project-pagamentos";
const CHECKOUT = "project-checkout";
const PAYMENTS_REPO = "repo-payments";
const WEB_REPO = "repo-web";

const tenant: ResolvedScope = { scopeType: "tenant", scopeId: null, projectId: null };
const project = (id: string): ResolvedScope => ({
  scopeType: "project",
  scopeId: id,
  projectId: id,
});
const repository = (id: string, projectId: string | null): ResolvedScope => ({
  scopeType: "repository",
  scopeId: id,
  projectId,
});

const perms = (...entries: Array<[EffectivePermission["permission"], string | null]>) =>
  entries.map(([permission, projectId]) => ({ permission, projectId }));

describe("ResolvedScope", () => {
  it("RuleScope continua valendo como apelido", () => {
    const rule: RuleScope = project(PAGAMENTOS);
    const resolved: ResolvedScope = rule;
    expect(resolved.projectId).toBe(PAGAMENTOS);
  });
});

describe("documentAppliesToRepository (escopo da busca)", () => {
  const payments = { id: PAYMENTS_REPO, projectId: PAGAMENTOS };

  it("documento de tenant, do projeto do repositório e do próprio repositório valem", () => {
    expect(documentAppliesToRepository(tenant, payments)).toBe(true);
    expect(documentAppliesToRepository(project(PAGAMENTOS), payments)).toBe(true);
    expect(documentAppliesToRepository(repository(PAYMENTS_REPO, PAGAMENTOS), payments)).toBe(true);
  });

  it("documento de outro projeto e de outro repositório não valem", () => {
    expect(documentAppliesToRepository(project(CHECKOUT), payments)).toBe(false);
    expect(documentAppliesToRepository(repository(WEB_REPO, PAGAMENTOS), payments)).toBe(false);
  });
});

describe("searchScopesFor", () => {
  it("sem repositório, só o escopo de tenant", () => {
    expect(searchScopesFor(null)).toEqual([{ scopeType: "tenant", scopeId: null }]);
  });

  it("com repositório: tenant, projeto dele e o próprio repositório", () => {
    expect(searchScopesFor({ id: PAYMENTS_REPO, projectId: PAGAMENTOS })).toEqual([
      { scopeType: "tenant", scopeId: null },
      { scopeType: "project", scopeId: PAGAMENTOS },
      { scopeType: "repository", scopeId: PAYMENTS_REPO },
    ]);
  });
});

describe("canReadDocumentScope", () => {
  const developerInPagamentos = perms(["pipeline.execute", PAGAMENTOS]);

  it("documento de tenant é lido por qualquer usuário", () => {
    expect(canReadDocumentScope(developerInPagamentos, tenant)).toBe(true);
    expect(canReadDocumentScope([], tenant)).toBe(true);
  });

  it("de projeto e de repositório, só por quem enxerga o projeto", () => {
    expect(canReadDocumentScope(developerInPagamentos, project(PAGAMENTOS))).toBe(true);
    expect(canReadDocumentScope(developerInPagamentos, repository(PAYMENTS_REPO, PAGAMENTOS))).toBe(
      true,
    );
    expect(canReadDocumentScope(developerInPagamentos, project(CHECKOUT))).toBe(false);
    expect(canReadDocumentScope(perms(["audit.read", null]), project(CHECKOUT))).toBe(true);
  });

  it("de repositório desvinculado, só por quem vê o tenant inteiro", () => {
    expect(canReadDocumentScope(developerInPagamentos, repository(WEB_REPO, null))).toBe(false);
    expect(canReadDocumentScope(perms(["audit.read", null]), repository(WEB_REPO, null))).toBe(
      true,
    );
  });
});

describe("canManageDocumentScope", () => {
  const poTenant = perms(["knowledge.upload", null]);
  const poPagamentos = perms(["knowledge.upload", PAGAMENTOS]);

  it("knowledge.upload no tenant inteiro gerencia qualquer documento", () => {
    expect(canManageDocumentScope(poTenant, tenant)).toBe(true);
    expect(canManageDocumentScope(poTenant, project(CHECKOUT))).toBe(true);
    expect(canManageDocumentScope(poTenant, repository(WEB_REPO, null))).toBe(true);
  });

  it("restrito a um projeto: só o projeto e os repositórios dele", () => {
    expect(canManageDocumentScope(poPagamentos, project(PAGAMENTOS))).toBe(true);
    expect(canManageDocumentScope(poPagamentos, repository(PAYMENTS_REPO, PAGAMENTOS))).toBe(true);
    expect(canManageDocumentScope(poPagamentos, tenant)).toBe(false);
    expect(canManageDocumentScope(poPagamentos, project(CHECKOUT))).toBe(false);
    expect(canManageDocumentScope(poPagamentos, repository(WEB_REPO, null))).toBe(false);
  });

  it("outra permissão não serve", () => {
    expect(canManageDocumentScope(perms(["rules.manage", null]), tenant)).toBe(false);
  });
});

describe("fila e jobs da base de conhecimento", () => {
  it("nomes", () => {
    expect(KNOWLEDGE_QUEUE).toBe("knowledge");
    expect(KNOWLEDGE_INGEST_JOB).toBe("knowledge.ingest");
    expect(KNOWLEDGE_RULES_SUGGEST_JOB).toBe("knowledge.rules.suggest");
    expect(KNOWLEDGE_INGESTION_SWEEP_JOB).toBe("knowledge.ingestion.sweep");
  });

  it("ids por versão, sem ':' (o BullMQ não aceita)", () => {
    const ingest = knowledgeIngestJobId({ versionId: "0193a1b2-0000-7000-8000-000000000001" });
    const suggest = knowledgeRulesSuggestJobId({
      versionId: "0193a1b2-0000-7000-8000-000000000001",
    });
    expect(ingest).toBe("knowledge-ingest_0193a1b2-0000-7000-8000-000000000001");
    expect(suggest).toBe("knowledge-rules-suggest_0193a1b2-0000-7000-8000-000000000001");
    expect(ingest).not.toContain(":");
    expect(suggest).not.toContain(":");
  });

  it("a ingestão tenta 3 vezes e sai da fila ao terminar", () => {
    expect(KNOWLEDGE_INGEST_JOB_OPTIONS).toMatchObject({
      attempts: 3,
      removeOnComplete: true,
      removeOnFail: true,
    });
  });
});
