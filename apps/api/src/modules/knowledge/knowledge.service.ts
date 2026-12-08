// Base de conhecimento (RF-010, feature 006): `knowledge_documents` guarda o documento e cada arquivo enviado
// é uma versão. O envio grava o arquivo no storage dentro da transação que cria a versão `pending`; depois do
// commit, a ingestão é enfileirada para o worker. A busca roda aqui (ADR-0009): embedding da consulta pelo
// pacote `@issue-pilot/knowledge` e trechos filtrados por tenant (RLS) e escopo.
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  KNOWLEDGE_MESSAGES,
  type KnowledgeDocument,
  type KnowledgeSearchHit,
  type KnowledgeSearchInput,
  type KnowledgeUploadFields,
  type ListKnowledgeDocumentsQuery,
  type PageMeta,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  knowledgeRepo,
  projectsRepo,
  repositoriesRepo,
  rulesRepo,
  type DbClient,
  type KnowledgeDocumentView,
  type NewKnowledgeFile,
  type Tx,
} from "@issue-pilot/db";
import {
  canManageDocumentScope,
  canReadDocumentScope,
  hasAccessToProject,
  knowledgeEventPayload,
  projectsVisibleTo,
  ruleEventPayload,
  searchScopesFor,
  type KnowledgeEventType,
  type KnowledgeIngestJobData,
  type ResolvedScope,
} from "@issue-pilot/domain";
import {
  detectFileKind,
  EmbeddingsUnavailableError,
  searchKnowledge,
  type KnowledgeMimeType,
  type KnowledgeServices,
} from "@issue-pilot/knowledge";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { RateLimiter } from "../../common/rate-limit/rate-limiter.js";
import type { AppConfig } from "../../config.js";
import type { KnowledgeIngestionQueue } from "../../infra/queues.js";
import {
  APP_CONFIG,
  DB_CLIENT,
  KNOWLEDGE_INGESTION_QUEUE,
  KNOWLEDGE_SERVICES,
} from "../../infra/tokens.js";
import { toKnowledgeDocument, toSearchHit } from "./mappers.js";
import { originalFileName, type UploadedKnowledgeFile } from "./upload.interceptor.js";

/** Arquivo do envio já conferido: formato pela extensão e pelo conteúdo, e o resumo SHA-256. */
interface CheckedFile extends NewKnowledgeFile {
  mimeType: KnowledgeMimeType;
  bytes: Uint8Array;
}

@Injectable()
export class KnowledgeService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(KNOWLEDGE_SERVICES) private readonly knowledge: KnowledgeServices,
    @Inject(KNOWLEDGE_INGESTION_QUEUE) private readonly queue: KnowledgeIngestionQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly limiter: RateLimiter,
  ) {}

  /** Documentos não arquivados que o usuário pode ler: os de tenant e os dos projetos que ele enxerga. */
  async list(
    auth: UserAuth,
    query: ListKnowledgeDocumentsQuery,
  ): Promise<{ data: KnowledgeDocument[]; meta: PageMeta }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { rows, total } = await knowledgeRepo.listDocuments(tx, {
        ingestionStatus: query.ingestionStatus,
        scopeType: query.scopeType,
        projectId: query.projectId,
        docType: query.docType,
        projectIds: projectsVisibleTo(auth.permissions),
        page: query.page,
        pageSize: query.pageSize,
      });
      return {
        data: rows.map(toKnowledgeDocument),
        meta: { page: query.page, pageSize: query.pageSize, total },
      };
    });
  }

  /** O documento com as versões; arquivado continua consultável. */
  async get(auth: UserAuth, documentId: string): Promise<KnowledgeDocument> {
    return this.db.withTenant(auth.tenantId, async (tx) =>
      toKnowledgeDocument(await this.findReadable(tx, auth, documentId)),
    );
  }

  /** Documento novo, com a versão 1 na fila de ingestão. */
  async upload(
    auth: UserAuth,
    fields: KnowledgeUploadFields,
    upload: UploadedKnowledgeFile | undefined,
  ): Promise<KnowledgeDocument> {
    const file = checkFile(upload);
    const { document, job } = await this.db.withTenant(auth.tenantId, async (tx) => {
      const scope = await this.resolveInputScope(tx, auth, fields);
      if (!canManageDocumentScope(auth.permissions, scope)) throw ApiError.forbidden();
      const row = await knowledgeRepo.insertDocument(tx, {
        id: uuidv7(),
        versionId: uuidv7(),
        tenantId: auth.tenantId,
        // Sem título, vale o nome do arquivo (cortado no limite do contrato).
        title: fields.title ?? file.fileName.slice(0, 200),
        docType: fields.docType,
        scopeType: fields.scopeType,
        scopeId: fields.scopeId,
        uploadedBy: auth.userId,
        file: fileValues(file),
      });
      return this.stored(tx, auth, row, file);
    });
    // Depois do commit: o documento já está salvo; falha ao enfileirar só é logada.
    await this.queue.enqueue(job);
    return document;
  }

  /** Versão nova de um documento não arquivado. A anterior continua na busca até esta ficar `indexed`. */
  async uploadVersion(
    auth: UserAuth,
    documentId: string,
    upload: UploadedKnowledgeFile | undefined,
  ): Promise<KnowledgeDocument> {
    const file = checkFile(upload);
    const { document, job } = await this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.findManageable(tx, auth, documentId);
      if (current.archivedAt !== null) throw ApiError.conflict(KNOWLEDGE_MESSAGES.archived);
      const row = await knowledgeRepo.addDocumentVersion(tx, documentId, {
        versionId: uuidv7(),
        uploadedBy: auth.userId,
        file: fileValues(file),
      });
      // Arquivado por outra pessoa entre a leitura e a gravação.
      if (!row) throw ApiError.conflict(KNOWLEDGE_MESSAGES.archived);
      return this.stored(tx, auth, row, file);
    });
    await this.queue.enqueue(job);
    return document;
  }

  /**
   * Arquiva o documento: ele sai da lista e da busca, e as regras sugeridas pendentes que vieram dele são
   * recusadas. Repetir não muda nada nem grava outro evento.
   */
  async archive(auth: UserAuth, documentId: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      await this.findManageable(tx, auth, documentId);
      const archived = await knowledgeRepo.archiveDocument(tx, documentId);
      if (!archived) return;
      await this.event(tx, auth, "knowledge.document_archived", archived, null, {
        reason: "manual",
      });
      for (const rule of await rulesRepo.rejectSuggestedRulesOfDocument(tx, documentId)) {
        await appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: "rule.rejected",
          actorType: "user",
          actorId: auth.userId,
          projectId: rule.projectId,
          ruleVersionIds: [rule.currentVersionId],
          payload: ruleEventPayload(rule, { reason: "document_archived", documentId }),
        });
      }
    });
  }

  /**
   * Busca por similaridade (MCP `search_knowledge`). Sem repositório, só documentos de tenant; com ele, os de
   * tenant, os do projeto do repositório e os do próprio repositório.
   */
  async search(auth: UserAuth, input: KnowledgeSearchInput): Promise<KnowledgeSearchHit[]> {
    // Cada busca gera um embedding pago (ADR-0009): limite por usuário, depois da validação da entrada.
    await this.limiter.hit(
      "knowledge-search",
      auth.userId,
      this.config.rateLimits.knowledgeSearchPerUserPerMinute,
      KNOWLEDGE_MESSAGES.searchRateLimited,
    );
    const repository = input.repositoryId
      ? await this.db.withTenant(auth.tenantId, async (tx) => {
          const row = await repositoriesRepo.findRepository(tx, input.repositoryId!);
          if (!row || !hasAccessToProject(auth.permissions, row.projectId)) {
            throw ApiError.notFound();
          }
          return { id: row.id, projectId: row.projectId };
        })
      : null;
    try {
      const hits = await searchKnowledge(
        { db: this.db, embedder: this.knowledge.embedder },
        {
          tenantId: auth.tenantId,
          query: input.query,
          scopes: searchScopesFor(repository),
          docTypes: input.docTypes,
          limit: input.limit,
        },
      );
      return hits.map(toSearchHit);
    } catch (error) {
      if (error instanceof EmbeddingsUnavailableError) {
        throw new ApiError(503, "SERVICE_UNAVAILABLE", KNOWLEDGE_MESSAGES.searchUnavailable);
      }
      throw error;
    }
  }

  /**
   * Grava o arquivo da versão mais nova no storage e o evento do envio, ainda dentro da transação: se o
   * storage falhar, nada fica gravado no banco.
   */
  private async stored(
    tx: Tx,
    auth: UserAuth,
    row: KnowledgeDocumentView,
    file: CheckedFile,
  ): Promise<{ document: KnowledgeDocument; job: KnowledgeIngestJobData }> {
    const version = row.versions[0]!;
    await this.knowledge.storage.put(version.storageKey, file.bytes, file.mimeType);
    await this.event(tx, auth, "knowledge.document_uploaded", row, version);
    return {
      document: toKnowledgeDocument(row),
      job: { tenantId: auth.tenantId, documentId: row.id, versionId: version.id },
    };
  }

  /**
   * Escopo informado no envio, com o projeto resolvido. Projeto ou repositório inexistente, de outro tenant
   * (o RLS esconde) ou que o usuário não enxerga → 404. Projeto arquivado é aceito.
   */
  private async resolveInputScope(
    tx: Tx,
    auth: UserAuth,
    fields: KnowledgeUploadFields,
  ): Promise<ResolvedScope> {
    if (fields.scopeType === "tenant" || fields.scopeId === null) {
      return { scopeType: "tenant", scopeId: null, projectId: null };
    }
    let projectId: string;
    if (fields.scopeType === "project") {
      if (!hasAccessToProject(auth.permissions, fields.scopeId)) throw ApiError.notFound();
      if (!(await projectsRepo.findProject(tx, fields.scopeId))) throw ApiError.notFound();
      projectId = fields.scopeId;
    } else {
      // Trava o repositório até o commit: um desvínculo concorrente espera o documento existir e o arquiva.
      const repository = await repositoriesRepo.findRepository(tx, fields.scopeId, {
        lock: "share",
      });
      if (!repository || !hasAccessToProject(auth.permissions, repository.projectId)) {
        throw ApiError.notFound();
      }
      projectId = repository.projectId;
    }
    return { scopeType: fields.scopeType, scopeId: fields.scopeId, projectId };
  }

  /** O documento, se existe e o usuário pode lê-lo (senão 404, como documento de outro tenant). */
  private async findReadable(
    tx: Tx,
    auth: UserAuth,
    documentId: string,
  ): Promise<KnowledgeDocumentView> {
    const row = await knowledgeRepo.findDocument(tx, documentId);
    if (!row || !canReadDocumentScope(auth.permissions, row)) throw ApiError.notFound();
    return row;
  }

  /** O documento, se o usuário pode geri-lo no escopo em que foi gravado (403 se só pode ler). */
  private async findManageable(
    tx: Tx,
    auth: UserAuth,
    documentId: string,
  ): Promise<KnowledgeDocumentView> {
    const row = await this.findReadable(tx, auth, documentId);
    if (!canManageDocumentScope(auth.permissions, row)) throw ApiError.forbidden();
    return row;
  }

  private async event(
    tx: Tx,
    auth: UserAuth,
    eventType: KnowledgeEventType,
    row: KnowledgeDocumentView,
    version: KnowledgeDocumentView["versions"][number] | null,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await appendEvent(tx, {
      tenantId: auth.tenantId,
      eventType,
      actorType: "user",
      actorId: auth.userId,
      projectId: row.projectId,
      payload: knowledgeEventPayload(row, version, extra),
    });
  }
}

/** Confere o arquivo do envio: presente (400), no formato aceito (415). O tamanho é barrado antes (413). */
function checkFile(upload: UploadedKnowledgeFile | undefined): CheckedFile {
  if (!upload) {
    const message = KNOWLEDGE_MESSAGES.noFile;
    throw ApiError.validation(message, [{ field: "file", message }]);
  }
  const fileName = originalFileName(upload);
  const bytes = new Uint8Array(upload.buffer);
  const mimeType = detectFileKind(fileName, bytes);
  if (!mimeType) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", KNOWLEDGE_MESSAGES.unsupportedFormat);
  }
  return {
    fileName,
    mimeType,
    sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes,
  };
}

const fileValues = ({ fileName, mimeType, sizeBytes, sha256 }: CheckedFile): NewKnowledgeFile => ({
  fileName,
  mimeType,
  sizeBytes,
  sha256,
});
