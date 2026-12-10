// Base de conhecimento (feature 006): documentos, versões e trechos com embedding.
// Toda função recebe a transação de `withTenant`: o RLS garante o tenant. O escopo não tem FK (o repositório
// pode ter sido desvinculado), então o projeto e o nome do escopo vêm por LEFT JOIN, como nas regras.
import { and, asc, count, desc, eq, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../client.js";
import { projects, users } from "../schema/identity.js";
import {
  knowledgeChunks,
  knowledgeDocuments,
  knowledgeDocumentVersions,
} from "../schema/knowledge.js";
import { repositories } from "../schema/projects.js";

export type KnowledgeDocumentRow = typeof knowledgeDocuments.$inferSelect;
export type KnowledgeDocumentVersionRow = typeof knowledgeDocumentVersions.$inferSelect;
export type KnowledgeDocTypeValue = KnowledgeDocumentRow["docType"];
export type IngestionStatusValue = KnowledgeDocumentVersionRow["ingestionStatus"];
export type KnowledgeScopeTypeValue = KnowledgeDocumentRow["scopeType"];

export interface KnowledgeVersionView extends KnowledgeDocumentVersionRow {
  uploadedByName: string | null;
}

/** Documento com o escopo resolvido e as versões, da mais nova para a mais antiga. */
export interface KnowledgeDocumentView extends KnowledgeDocumentRow {
  /** Projeto do documento: o do escopo `project`, ou o do repositório; nulo no `tenant` e em repositório desvinculado. */
  projectId: string | null;
  /** Nome do projeto ou `dono/nome` do repositório; nulo no `tenant` e em repositório desvinculado. */
  scopeName: string | null;
  versions: KnowledgeVersionView[];
}

/** Documento sem as versões, com o projeto resolvido (o que os jobs precisam). */
export interface KnowledgeDocumentScope extends KnowledgeDocumentRow {
  projectId: string | null;
}

export interface NewKnowledgeFile {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface NewChunkValues {
  id: string;
  ordinal: number;
  heading: string | null;
  content: string;
  embedding: number[];
}

export interface KnowledgeSearchScope {
  scopeType: KnowledgeScopeTypeValue;
  scopeId: string | null;
}

export interface KnowledgeChunkHit {
  content: string;
  heading: string | null;
  /** Similaridade de cosseno entre a consulta e o trecho. */
  score: number;
  documentId: string;
  documentVersionId: string;
  title: string;
  version: number;
}

/** Chave do arquivo no storage (contracts/modelo-de-dados.md › `storage_key`). */
export function knowledgeStorageKey(tenantId: string, documentId: string, version: number): string {
  return `tenants/${tenantId}/knowledge/${documentId}/${version}`;
}

const projectIdSql = sql<string | null>`case ${knowledgeDocuments.scopeType}
  when 'project' then ${projects.id}
  when 'repository' then ${repositories.projectId}
  end`;
const scopeNameSql = sql<string | null>`case ${knowledgeDocuments.scopeType}
  when 'project' then ${projects.name}
  when 'repository' then ${repositories.fullName}
  end`;

function selectDocuments(tx: Tx) {
  return tx
    .select({ document: knowledgeDocuments, projectId: projectIdSql, scopeName: scopeNameSql })
    .from(knowledgeDocuments)
    .leftJoin(
      projects,
      and(eq(knowledgeDocuments.scopeType, "project"), eq(projects.id, knowledgeDocuments.scopeId)),
    )
    .leftJoin(
      repositories,
      and(
        eq(knowledgeDocuments.scopeType, "repository"),
        eq(repositories.id, knowledgeDocuments.scopeId),
      ),
    );
}

type DocumentSelectRow = Awaited<ReturnType<typeof selectDocuments>>[number];

/** Versões dos documentos dados, da mais nova para a mais antiga, com o nome de quem enviou. */
async function versionsOf(
  tx: Tx,
  documentIds: readonly string[],
): Promise<Map<string, KnowledgeVersionView[]>> {
  const byDocument = new Map<string, KnowledgeVersionView[]>();
  if (documentIds.length === 0) return byDocument;
  const rows = await tx
    .select({ version: knowledgeDocumentVersions, uploadedByName: users.name })
    .from(knowledgeDocumentVersions)
    .leftJoin(users, eq(users.id, knowledgeDocumentVersions.uploadedBy))
    .where(inArray(knowledgeDocumentVersions.documentId, [...documentIds]))
    .orderBy(desc(knowledgeDocumentVersions.version));
  for (const { version, uploadedByName } of rows) {
    const list = byDocument.get(version.documentId) ?? [];
    list.push({ ...version, uploadedByName });
    byDocument.set(version.documentId, list);
  }
  return byDocument;
}

async function toViews(tx: Tx, rows: DocumentSelectRow[]): Promise<KnowledgeDocumentView[]> {
  const versions = await versionsOf(
    tx,
    rows.map((row) => row.document.id),
  );
  return rows.map(({ document, projectId, scopeName }) => ({
    ...document,
    projectId,
    scopeName,
    versions: versions.get(document.id) ?? [],
  }));
}

/** O documento com as versões, ou nulo. `lock: "update"` trava a linha até o fim da transação. */
export async function findDocument(
  tx: Tx,
  documentId: string,
  options: { lock?: "update" } = {},
): Promise<KnowledgeDocumentView | null> {
  if (options.lock) {
    await tx
      .select({ id: knowledgeDocuments.id })
      .from(knowledgeDocuments)
      .where(eq(knowledgeDocuments.id, documentId))
      .for(options.lock);
  }
  // A linha do documento e as versões vêm de duas consultas. Sem a trava, o worker pode gravar a indexação
  // (status da versão + `indexed_version`, numa transação só) entre as duas, e a leitura sairia com a versão
  // `indexed` e o `indexed_version` antigo. Como toda mudança de `indexed_version` atualiza o `updated_at` do
  // documento, a leitura é refeita enquanto ele mudar no meio.
  for (let attempt = 1; ; attempt += 1) {
    const rows = await selectDocuments(tx).where(eq(knowledgeDocuments.id, documentId));
    const [view] = await toViews(tx, rows);
    if (!view || options.lock || attempt === 3) return view ?? null;
    const [after] = await tx
      .select({ updatedAt: knowledgeDocuments.updatedAt })
      .from(knowledgeDocuments)
      .where(eq(knowledgeDocuments.id, documentId));
    if (!after || after.updatedAt.getTime() === view.updatedAt.getTime()) return view;
  }
}

/** Documento novo com a versão 1 `pending`. */
export async function insertDocument(
  tx: Tx,
  values: {
    id: string;
    versionId: string;
    tenantId: string;
    title: string;
    docType: KnowledgeDocTypeValue;
    scopeType: KnowledgeScopeTypeValue;
    scopeId: string | null;
    uploadedBy: string;
    file: NewKnowledgeFile;
  },
): Promise<KnowledgeDocumentView> {
  await tx.insert(knowledgeDocuments).values({
    id: values.id,
    tenantId: values.tenantId,
    title: values.title,
    docType: values.docType,
    scopeType: values.scopeType,
    scopeId: values.scopeId,
    currentVersion: 1,
  });
  await tx.insert(knowledgeDocumentVersions).values({
    id: values.versionId,
    tenantId: values.tenantId,
    documentId: values.id,
    version: 1,
    storageKey: knowledgeStorageKey(values.tenantId, values.id, 1),
    uploadedBy: values.uploadedBy,
    ...values.file,
  });
  return (await findDocument(tx, values.id))!;
}

/**
 * Versão nova de um documento não arquivado. O `UPDATE` soma 1 a `current_version` e trava a linha, então
 * dois envios simultâneos recebem versões diferentes. Devolve nulo se o documento não existe ou foi arquivado.
 */
export async function addDocumentVersion(
  tx: Tx,
  documentId: string,
  values: { versionId: string; uploadedBy: string; file: NewKnowledgeFile },
): Promise<KnowledgeDocumentView | null> {
  const [updated] = await tx
    .update(knowledgeDocuments)
    .set({ currentVersion: sql`${knowledgeDocuments.currentVersion} + 1`, updatedAt: sql`now()` })
    .where(and(eq(knowledgeDocuments.id, documentId), isNull(knowledgeDocuments.archivedAt)))
    .returning({
      tenantId: knowledgeDocuments.tenantId,
      version: knowledgeDocuments.currentVersion,
    });
  if (!updated) return null;
  await tx.insert(knowledgeDocumentVersions).values({
    id: values.versionId,
    tenantId: updated.tenantId,
    documentId,
    version: updated.version,
    storageKey: knowledgeStorageKey(updated.tenantId, documentId, updated.version),
    uploadedBy: values.uploadedBy,
    ...values.file,
  });
  return findDocument(tx, documentId);
}

/** Arquiva o documento. Devolve nulo se ele não existe ou já estava arquivado (repetir não muda nada). */
export async function archiveDocument(
  tx: Tx,
  documentId: string,
): Promise<KnowledgeDocumentView | null> {
  const updated = await tx
    .update(knowledgeDocuments)
    .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(knowledgeDocuments.id, documentId), isNull(knowledgeDocuments.archivedAt)))
    .returning({ id: knowledgeDocuments.id });
  return updated.length > 0 ? findDocument(tx, documentId) : null;
}

/**
 * Desvínculo do repositório: arquiva os documentos de escopo `repository` dele. Chame com a linha do
 * repositório travada e antes de apagá-lo, na mesma transação, para os documentos devolvidos ainda trazerem
 * o nome e o projeto.
 */
export async function archiveRepositoryDocuments(
  tx: Tx,
  repositoryId: string,
): Promise<KnowledgeDocumentView[]> {
  const updated = await tx
    .update(knowledgeDocuments)
    .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(knowledgeDocuments.scopeType, "repository"),
        eq(knowledgeDocuments.scopeId, repositoryId),
        isNull(knowledgeDocuments.archivedAt),
      ),
    )
    .returning({ id: knowledgeDocuments.id });
  if (updated.length === 0) return [];
  const rows = await selectDocuments(tx)
    .where(
      inArray(
        knowledgeDocuments.id,
        updated.map((row) => row.id),
      ),
    )
    .orderBy(asc(knowledgeDocuments.createdAt), asc(knowledgeDocuments.id));
  return toViews(tx, rows);
}

export interface ListKnowledgeDocumentsOptions {
  /** Status da versão mais nova. */
  ingestionStatus?: IngestionStatusValue;
  scopeType?: KnowledgeScopeTypeValue;
  /** Documentos do projeto e dos repositórios dele. */
  projectId?: string;
  docType?: KnowledgeDocTypeValue;
  /** `null` = todos os projetos do tenant; senão só os documentos de tenant e os desses projetos. */
  projectIds: string[] | null;
  page: number;
  pageSize: number;
}

/** Documentos não arquivados que o usuário pode ler, em ordem de título (sem diferenciar maiúsculas). */
export async function listDocuments(
  tx: Tx,
  options: ListKnowledgeDocumentsOptions,
): Promise<{ rows: KnowledgeDocumentView[]; total: number }> {
  const filters: SQL[] = [isNull(knowledgeDocuments.archivedAt)];
  if (options.scopeType) filters.push(eq(knowledgeDocuments.scopeType, options.scopeType));
  if (options.docType) filters.push(eq(knowledgeDocuments.docType, options.docType));
  if (options.projectId) {
    filters.push(
      or(eq(projects.id, options.projectId), eq(repositories.projectId, options.projectId))!,
    );
  }
  if (options.ingestionStatus) {
    filters.push(sql`exists (
      select 1 from ${knowledgeDocumentVersions}
      where ${knowledgeDocumentVersions.tenantId} = ${knowledgeDocuments.tenantId}
        and ${knowledgeDocumentVersions.documentId} = ${knowledgeDocuments.id}
        and ${knowledgeDocumentVersions.version} = ${knowledgeDocuments.currentVersion}
        and ${knowledgeDocumentVersions.ingestionStatus} = ${options.ingestionStatus}
    )`);
  }
  if (options.projectIds !== null) {
    filters.push(
      options.projectIds.length === 0
        ? eq(knowledgeDocuments.scopeType, "tenant")
        : or(
            eq(knowledgeDocuments.scopeType, "tenant"),
            inArray(projects.id, options.projectIds),
            inArray(repositories.projectId, options.projectIds),
          )!,
    );
  }
  const where = and(...filters);

  const [totalRow] = await tx
    .select({ total: count() })
    .from(knowledgeDocuments)
    .leftJoin(
      projects,
      and(eq(knowledgeDocuments.scopeType, "project"), eq(projects.id, knowledgeDocuments.scopeId)),
    )
    .leftJoin(
      repositories,
      and(
        eq(knowledgeDocuments.scopeType, "repository"),
        eq(repositories.id, knowledgeDocuments.scopeId),
      ),
    )
    .where(where);
  const rows = await selectDocuments(tx)
    .where(where)
    .orderBy(asc(sql`lower(${knowledgeDocuments.title})`), asc(knowledgeDocuments.id))
    .limit(options.pageSize)
    .offset((options.page - 1) * options.pageSize);
  return { rows: await toViews(tx, rows), total: totalRow?.total ?? 0 };
}

/**
 * Documentos não arquivados com a versão atual `failed`, no escopo da saúde da configuração (feature 008):
 * sempre os de tenant; com `projectId`, também os do projeto; com `repositoryIds`, os desses repositórios.
 */
export async function countFailedDocuments(
  tx: Tx,
  scope: { projectId?: string; repositoryIds?: readonly string[] },
): Promise<number> {
  const scopes: SQL[] = [eq(knowledgeDocuments.scopeType, "tenant")];
  if (scope.projectId) {
    scopes.push(
      and(
        eq(knowledgeDocuments.scopeType, "project"),
        eq(knowledgeDocuments.scopeId, scope.projectId),
      )!,
    );
  }
  if (scope.repositoryIds && scope.repositoryIds.length > 0) {
    scopes.push(
      and(
        eq(knowledgeDocuments.scopeType, "repository"),
        inArray(knowledgeDocuments.scopeId, [...scope.repositoryIds]),
      )!,
    );
  }
  const [row] = await tx
    .select({ total: count() })
    .from(knowledgeDocuments)
    .innerJoin(
      knowledgeDocumentVersions,
      and(
        eq(knowledgeDocumentVersions.documentId, knowledgeDocuments.id),
        eq(knowledgeDocumentVersions.version, knowledgeDocuments.currentVersion),
      ),
    )
    .where(
      and(
        isNull(knowledgeDocuments.archivedAt),
        eq(knowledgeDocumentVersions.ingestionStatus, "failed"),
        or(...scopes),
      ),
    );
  return row?.total ?? 0;
}

export interface KnowledgeVersionWithDocument {
  document: KnowledgeDocumentScope;
  version: KnowledgeDocumentVersionRow;
}

/**
 * A versão com o documento dela (projeto resolvido), ou nulo. `lockDocument: "share"` trava a linha do
 * documento até o fim da transação antes de lê-la: um arquivamento em andamento termina antes (e a leitura
 * já o enxerga), e um que comece depois espera esta transação.
 */
export async function findVersion(
  tx: Tx,
  versionId: string,
  options: { lockDocument?: "share" } = {},
): Promise<KnowledgeVersionWithDocument | null> {
  const [version] = await tx
    .select()
    .from(knowledgeDocumentVersions)
    .where(eq(knowledgeDocumentVersions.id, versionId));
  if (!version) return null;
  if (options.lockDocument) {
    await tx
      .select({ id: knowledgeDocuments.id })
      .from(knowledgeDocuments)
      .where(eq(knowledgeDocuments.id, version.documentId))
      .for(options.lockDocument);
  }
  const [row] = await selectDocuments(tx).where(eq(knowledgeDocuments.id, version.documentId));
  if (!row) return null;
  return { document: { ...row.document, projectId: row.projectId }, version };
}

/**
 * O worker assume a versão: `pending → processing`. Uma versão já em `processing` só é retomada se está
 * parada desde antes de `processingStaleBefore` (o worker caiu no meio). Devolve nulo se outra entrega do
 * job já a assumiu, se ela já terminou ou se o documento foi arquivado (não vale gastar embeddings com ele).
 * Cada vez que a versão é assumida soma 1 em `ingestion_attempts`: quem chama encerra a versão acima do teto.
 */
export async function claimVersionForIngestion(
  tx: Tx,
  versionId: string,
  processingStaleBefore: Date,
): Promise<KnowledgeVersionWithDocument | null> {
  const updated = await tx
    .update(knowledgeDocumentVersions)
    .set({
      ingestionStatus: "processing",
      ingestionError: null,
      ingestionAttempts: sql`${knowledgeDocumentVersions.ingestionAttempts} + 1`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(knowledgeDocumentVersions.id, versionId),
        or(
          eq(knowledgeDocumentVersions.ingestionStatus, "pending"),
          and(
            eq(knowledgeDocumentVersions.ingestionStatus, "processing"),
            lt(knowledgeDocumentVersions.updatedAt, processingStaleBefore),
          ),
        ),
        sql`exists (
          select 1 from ${knowledgeDocuments}
          where ${knowledgeDocuments.tenantId} = ${knowledgeDocumentVersions.tenantId}
            and ${knowledgeDocuments.id} = ${knowledgeDocumentVersions.documentId}
            and ${knowledgeDocuments.archivedAt} is null
        )`,
      ),
    )
    .returning({ id: knowledgeDocumentVersions.id });
  return updated.length > 0 ? findVersion(tx, versionId) : null;
}

/** Devolve a versão a `pending` para uma nova tentativa do job (falha passageira). */
export async function releaseVersionForRetry(tx: Tx, versionId: string): Promise<void> {
  await tx
    .update(knowledgeDocumentVersions)
    .set({ ingestionStatus: "pending", updatedAt: sql`now()` })
    .where(
      and(
        eq(knowledgeDocumentVersions.id, versionId),
        eq(knowledgeDocumentVersions.ingestionStatus, "processing"),
      ),
    );
}

/**
 * `processing → indexed`, com os trechos. A linha do documento é travada: se uma versão mais nova já foi
 * indexada, esta fica `indexed` sem trechos (`superseded`) e não rebaixa `indexed_version`; senão, os trechos
 * entram, `indexed_version` passa a ser esta versão e os trechos das outras versões do documento são apagados.
 * Devolve nulo se a versão não está em `processing`.
 */
export async function markVersionIndexed(
  tx: Tx,
  versionId: string,
  chunks: readonly NewChunkValues[],
): Promise<(KnowledgeVersionWithDocument & { superseded: boolean }) | null> {
  const [version] = await tx
    .update(knowledgeDocumentVersions)
    .set({ ingestionStatus: "indexed", ingestionError: null, updatedAt: sql`now()` })
    .where(
      and(
        eq(knowledgeDocumentVersions.id, versionId),
        eq(knowledgeDocumentVersions.ingestionStatus, "processing"),
      ),
    )
    .returning();
  if (!version) return null;
  const [document] = await tx
    .select()
    .from(knowledgeDocuments)
    .where(eq(knowledgeDocuments.id, version.documentId))
    .for("update");
  if (!document) return null;

  const superseded = document.indexedVersion !== null && document.indexedVersion > version.version;
  if (!superseded) {
    // Trechos de qualquer versão do documento saem: os das anteriores e os de uma entrega repetida desta.
    const versionIds = tx
      .select({ id: knowledgeDocumentVersions.id })
      .from(knowledgeDocumentVersions)
      .where(eq(knowledgeDocumentVersions.documentId, document.id));
    await tx.delete(knowledgeChunks).where(inArray(knowledgeChunks.documentVersionId, versionIds));
    // Em lotes: cada trecho leva um vetor de 1024 números.
    for (let start = 0; start < chunks.length; start += 100) {
      await tx.insert(knowledgeChunks).values(
        chunks.slice(start, start + 100).map((chunk) => ({
          id: chunk.id,
          tenantId: version.tenantId,
          documentVersionId: version.id,
          ordinal: chunk.ordinal,
          heading: chunk.heading,
          content: chunk.content,
          embedding: chunk.embedding,
          scopeType: document.scopeType,
          scopeId: document.scopeId,
          docType: document.docType,
        })),
      );
    }
    await tx
      .update(knowledgeDocuments)
      .set({ indexedVersion: version.version, updatedAt: sql`now()` })
      .where(eq(knowledgeDocuments.id, document.id));
  }
  const found = await findVersion(tx, versionId);
  return found ? { ...found, superseded } : null;
}

/** `processing → failed`, com o motivo exibido na tela. Devolve nulo se a versão não está em `processing`. */
export async function markVersionFailed(
  tx: Tx,
  versionId: string,
  error: string,
): Promise<KnowledgeVersionWithDocument | null> {
  const updated = await tx
    .update(knowledgeDocumentVersions)
    .set({ ingestionStatus: "failed", ingestionError: error, updatedAt: sql`now()` })
    .where(
      and(
        eq(knowledgeDocumentVersions.id, versionId),
        eq(knowledgeDocumentVersions.ingestionStatus, "processing"),
      ),
    )
    .returning({ id: knowledgeDocumentVersions.id });
  return updated.length > 0 ? findVersion(tx, versionId) : null;
}

/** Trechos da versão, em ordem (texto da sugestão de regras). */
export async function listVersionChunks(
  tx: Tx,
  versionId: string,
): Promise<Array<{ ordinal: number; heading: string | null; content: string }>> {
  return tx
    .select({
      ordinal: knowledgeChunks.ordinal,
      heading: knowledgeChunks.heading,
      content: knowledgeChunks.content,
    })
    .from(knowledgeChunks)
    .where(eq(knowledgeChunks.documentVersionId, versionId))
    .orderBy(asc(knowledgeChunks.ordinal));
}

/** O job de sugestão de regras terminou para a versão. Devolve falso se já estava marcado. */
export async function markRulesSuggested(tx: Tx, versionId: string): Promise<boolean> {
  const updated = await tx
    .update(knowledgeDocumentVersions)
    .set({ rulesSuggestedAt: sql`now()` })
    .where(
      and(
        eq(knowledgeDocumentVersions.id, versionId),
        isNull(knowledgeDocumentVersions.rulesSuggestedAt),
      ),
    )
    .returning({ id: knowledgeDocumentVersions.id });
  return updated.length > 0;
}

/** Trava a linha da versão até o fim da transação (o job de sugestão não roda duas vezes ao mesmo tempo). */
export async function lockVersion(
  tx: Tx,
  versionId: string,
): Promise<KnowledgeDocumentVersionRow | null> {
  const [row] = await tx
    .select()
    .from(knowledgeDocumentVersions)
    .where(eq(knowledgeDocumentVersions.id, versionId))
    .for("update");
  return row ?? null;
}

export interface SearchChunksOptions {
  embedding: number[];
  /** Escopos aplicáveis (tenant; com repositório, também o projeto e o próprio repositório). */
  scopes: readonly KnowledgeSearchScope[];
  docTypes?: readonly KnowledgeDocTypeValue[];
  limit: number;
}

/**
 * Busca por similaridade de cosseno. Só entram trechos da versão `indexed` mais recente de documentos não
 * arquivados, nos escopos dados; o tenant vem do RLS. O índice HNSW aproxima os vizinhos antes dos filtros:
 * a varredura iterativa do pgvector (0.8+) continua a busca até completar `limit`.
 */
export async function searchChunks(
  tx: Tx,
  options: SearchChunksOptions,
): Promise<KnowledgeChunkHit[]> {
  if (options.scopes.length === 0) return [];
  const vector = JSON.stringify(options.embedding);
  const distance = sql<number>`${knowledgeChunks.embedding} <=> ${vector}::vector`;
  const scopeFilters = options.scopes.map((scope) =>
    scope.scopeId === null
      ? and(eq(knowledgeChunks.scopeType, scope.scopeType), isNull(knowledgeChunks.scopeId))
      : and(
          eq(knowledgeChunks.scopeType, scope.scopeType),
          eq(knowledgeChunks.scopeId, scope.scopeId),
        ),
  );
  const filters: SQL[] = [
    isNull(knowledgeDocuments.archivedAt),
    eq(knowledgeDocuments.indexedVersion, knowledgeDocumentVersions.version),
    or(...scopeFilters)!,
  ];
  if (options.docTypes && options.docTypes.length > 0) {
    filters.push(inArray(knowledgeChunks.docType, [...options.docTypes]));
  }
  await tx.execute(sql`select set_config('hnsw.iterative_scan', 'relaxed_order', true)`);
  const rows = await tx
    .select({
      content: knowledgeChunks.content,
      heading: knowledgeChunks.heading,
      distance,
      documentId: knowledgeDocuments.id,
      documentVersionId: knowledgeDocumentVersions.id,
      title: knowledgeDocuments.title,
      version: knowledgeDocumentVersions.version,
    })
    .from(knowledgeChunks)
    .innerJoin(
      knowledgeDocumentVersions,
      and(
        eq(knowledgeDocumentVersions.tenantId, knowledgeChunks.tenantId),
        eq(knowledgeDocumentVersions.id, knowledgeChunks.documentVersionId),
      ),
    )
    .innerJoin(
      knowledgeDocuments,
      and(
        eq(knowledgeDocuments.tenantId, knowledgeDocumentVersions.tenantId),
        eq(knowledgeDocuments.id, knowledgeDocumentVersions.documentId),
      ),
    )
    .where(and(...filters))
    .orderBy(distance, asc(knowledgeChunks.ordinal))
    .limit(options.limit);
  // A ordem relaxada do índice pode vir levemente fora de ordem: a lista final é reordenada aqui.
  return rows
    .map(({ distance: d, ...rest }) => ({ ...rest, score: 1 - Number(d) }))
    .sort((a, b) => b.score - a.score);
}
