// Documentos, versões e trechos da base de conhecimento no banco (feature 006; contracts/modelo-de-dados.md).
// Roda contra Postgres real com os papéis app_user e migrator. Cada execução cria tenants novos.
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

type Fixture = { tenantId: string; userId: string; projectId: string };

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

async function seedTenant(label: string): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const f = { tenantId: randomUUID(), userId: randomUUID(), projectId: randomUUID() };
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
  });
  return f;
}

function insertDocument(
  tx: TransactionSql,
  values: { tenantId: string; id?: string; scopeType?: string; scopeId?: string | null },
) {
  return tx`
    insert into knowledge_documents (id, tenant_id, title, doc_type, scope_type, scope_id)
    values (${values.id ?? randomUUID()}, ${values.tenantId}, 'politica-lgpd.pdf', 'compliance',
            ${values.scopeType ?? "tenant"}, ${values.scopeId ?? null})
    returning id::text, current_version, indexed_version, archived_at`;
}

function insertVersion(
  tx: TransactionSql,
  values: {
    tenantId: string;
    documentId: string;
    uploadedBy: string;
    version?: number;
    id?: string;
  },
) {
  const version = values.version ?? 1;
  return tx`
    insert into knowledge_document_versions
      (id, tenant_id, document_id, version, storage_key, file_name, mime_type, size_bytes, sha256, uploaded_by)
    values (${values.id ?? randomUUID()}, ${values.tenantId}, ${values.documentId}, ${version},
            ${`tenants/${values.tenantId}/knowledge/${values.documentId}/${version}`}, 'politica-lgpd.pdf',
            'application/pdf', 1450, ${"0".repeat(64)}, ${values.uploadedBy})
    returning id::text, ingestion_status, ingestion_error, rules_suggested_at`;
}

const EMBEDDING = `[${Array.from({ length: 1024 }, () => "0.03").join(",")}]`;

function insertChunk(
  tx: TransactionSql,
  values: { tenantId: string; versionId: string; ordinal?: number; embedding?: string },
) {
  return tx`
    insert into knowledge_chunks
      (id, tenant_id, document_version_id, ordinal, heading, content, embedding, scope_type, doc_type)
    values (${randomUUID()}, ${values.tenantId}, ${values.versionId}, ${values.ordinal ?? 0}, 'Dados em logs',
            'Nenhum sistema pode logar CPF.', ${values.embedding ?? EMBEDDING}::vector, 'tenant', 'compliance')
    returning id::text`;
}

async function seedVersion(f: Fixture): Promise<{ documentId: string; versionId: string }> {
  return asTenant(app, f.tenantId, async (tx) => {
    const [document] = await insertDocument(tx, { tenantId: f.tenantId });
    const [version] = await insertVersion(tx, {
      tenantId: f.tenantId,
      documentId: document!.id as string,
      uploadedBy: f.userId,
    });
    return { documentId: document!.id as string, versionId: version!.id as string };
  });
}

let acme: Fixture;
let globex: Fixture;

beforeAll(async () => {
  acme = await seedTenant("acme");
  globex = await seedTenant("globex");
});

describe("knowledge_documents", () => {
  it("nasce na versão 1, sem versão indexada e sem arquivamento", async () => {
    const [row] = await asTenant(app, acme.tenantId, (tx) =>
      insertDocument(tx, { tenantId: acme.tenantId }),
    );
    expect(row).toMatchObject({ current_version: 1, indexed_version: null, archived_at: null });
  });

  it("escopo tenant não leva scope_id", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertDocument(tx, {
          tenantId: acme.tenantId,
          scopeType: "tenant",
          scopeId: acme.projectId,
        }),
      ),
    );
    expect(error).toEqual({ code: "23514", constraint: "knowledge_documents_scope_check" });
  });

  it.each(["project", "repository"])("escopo %s exige scope_id", async (scopeType) => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertDocument(tx, { tenantId: acme.tenantId, scopeType }),
      ),
    );
    expect(error).toEqual({ code: "23514", constraint: "knowledge_documents_scope_check" });
  });

  it("escopo de projeto com scope_id é aceito (sem FK: o alvo é conferido no service)", async () => {
    const rows = await asTenant(app, acme.tenantId, (tx) =>
      insertDocument(tx, { tenantId: acme.tenantId, scopeType: "project", scopeId: randomUUID() }),
    );
    expect(rows).toHaveLength(1);
  });

  it("não aceita documento com o tenant_id de outro tenant", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) => insertDocument(tx, { tenantId: globex.tenantId })),
    );
    expect(error.code).toBe("42501");
  });
});

describe("knowledge_document_versions", () => {
  it("nasce pendente, sem erro e sem sugestão de regras", async () => {
    const row = await asTenant(app, acme.tenantId, async (tx) => {
      const [document] = await insertDocument(tx, { tenantId: acme.tenantId });
      const [version] = await insertVersion(tx, {
        tenantId: acme.tenantId,
        documentId: document!.id as string,
        uploadedBy: acme.userId,
      });
      return version;
    });
    expect(row).toMatchObject({
      ingestion_status: "pending",
      ingestion_error: null,
      rules_suggested_at: null,
    });
  });

  it("versão é única por documento", async () => {
    const { documentId } = await seedVersion(acme);
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertVersion(tx, { tenantId: acme.tenantId, documentId, uploadedBy: acme.userId }),
      ),
    );
    expect(error).toEqual({
      code: "23505",
      constraint: "knowledge_document_versions_document_version_key",
    });
  });

  it("documento de outro tenant é recusado pela FK composta", async () => {
    const other = await seedVersion(globex);
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertVersion(tx, {
          tenantId: acme.tenantId,
          documentId: other.documentId,
          uploadedBy: acme.userId,
          version: 2,
        }),
      ),
    );
    expect(error).toEqual({ code: "23503", constraint: "knowledge_document_versions_document_fk" });
  });

  it("usuário de outro tenant é recusado pela FK composta", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, async (tx) => {
        const [document] = await insertDocument(tx, { tenantId: acme.tenantId });
        await insertVersion(tx, {
          tenantId: acme.tenantId,
          documentId: document!.id as string,
          uploadedBy: globex.userId,
        });
      }),
    );
    expect(error).toEqual({
      code: "23503",
      constraint: "knowledge_document_versions_uploaded_by_fk",
    });
  });
});

describe("knowledge_chunks", () => {
  it("grava o trecho com embedding de 1024 dimensões", async () => {
    const { versionId } = await seedVersion(acme);
    const rows = await asTenant(app, acme.tenantId, (tx) =>
      insertChunk(tx, { tenantId: acme.tenantId, versionId }),
    );
    expect(rows).toHaveLength(1);
  });

  it("embedding de outro tamanho é recusado", async () => {
    const { versionId } = await seedVersion(acme);
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertChunk(tx, { tenantId: acme.tenantId, versionId, embedding: "[0.1,0.2,0.3]" }),
      ),
    );
    expect(error.code).toBe("22000");
  });

  it("ordinal é único por versão", async () => {
    const { versionId } = await seedVersion(acme);
    const error = await pgError(
      asTenant(app, acme.tenantId, async (tx) => {
        await insertChunk(tx, { tenantId: acme.tenantId, versionId, ordinal: 3 });
        await insertChunk(tx, { tenantId: acme.tenantId, versionId, ordinal: 3 });
      }),
    );
    expect(error).toEqual({ code: "23505", constraint: "knowledge_chunks_version_ordinal_key" });
  });

  it("versão de outro tenant é recusada pela FK composta", async () => {
    const other = await seedVersion(globex);
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) =>
        insertChunk(tx, { tenantId: acme.tenantId, versionId: other.versionId }),
      ),
    );
    expect(error).toEqual({ code: "23503", constraint: "knowledge_chunks_document_version_fk" });
  });
});

describe("rules.source_document_version_id (FK da feature 006)", () => {
  const insertSuggested = (tx: TransactionSql, tenantId: string, versionId: string) => tx`
    insert into rules (id, tenant_id, scope_type, status, current_version, source_document_version_id)
    values (${randomUUID()}, ${tenantId}, 'tenant', 'suggested', 1, ${versionId})
    returning id::text`;

  it("aceita a versão de um documento do tenant", async () => {
    const { versionId } = await seedVersion(acme);
    const rows = await asTenant(app, acme.tenantId, (tx) =>
      insertSuggested(tx, acme.tenantId, versionId),
    );
    expect(rows).toHaveLength(1);
  });

  it("recusa versão inexistente", async () => {
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) => insertSuggested(tx, acme.tenantId, randomUUID())),
    );
    expect(error).toEqual({ code: "23503", constraint: "rules_source_document_version_fk" });
  });

  it("recusa versão de outro tenant", async () => {
    const other = await seedVersion(globex);
    const error = await pgError(
      asTenant(app, acme.tenantId, (tx) => insertSuggested(tx, acme.tenantId, other.versionId)),
    );
    expect(error).toEqual({ code: "23503", constraint: "rules_source_document_version_fk" });
  });
});
