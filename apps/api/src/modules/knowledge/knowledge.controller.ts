import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import {
  knowledgeSearchInputSchema,
  knowledgeUploadFieldsSchema,
  listKnowledgeDocumentsQuerySchema,
  type KnowledgeDocument,
  type KnowledgeSearchHit,
  type KnowledgeSearchInput,
  type KnowledgeUploadFields,
  type ListKnowledgeDocumentsQuery,
  type PageMeta,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { KnowledgeService } from "./knowledge.service.js";
import { KnowledgeUploadInterceptor, type UploadedKnowledgeFile } from "./upload.interceptor.js";

// Nas escritas o escopo vem do corpo (envio) ou do documento gravado (nova versão, arquivar): o guard barra
// quem não tem `knowledge.upload` em lugar nenhum, antes de o arquivo ser lido, e o service confere o escopo
// exato. As leituras e a busca seguem a visibilidade do projeto (qualquer usuário lê os documentos de tenant).
@Controller("knowledge")
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  /** GET /knowledge/documents (listKnowledgeDocuments). */
  @Get("documents")
  list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(listKnowledgeDocumentsQuerySchema)) query: ListKnowledgeDocumentsQuery,
  ): Promise<{ data: KnowledgeDocument[]; meta: PageMeta }> {
    return this.knowledge.list(auth, query);
  }

  /** POST /knowledge/documents (uploadKnowledgeDocument): versão 1, aceita para indexação. */
  @Post("documents")
  @HttpCode(202)
  @RequirePermission("knowledge.upload", { anyScope: true })
  @UseInterceptors(KnowledgeUploadInterceptor)
  upload(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(knowledgeUploadFieldsSchema)) fields: KnowledgeUploadFields,
    @UploadedFile() file: UploadedKnowledgeFile | undefined,
  ): Promise<KnowledgeDocument> {
    return this.knowledge.upload(auth, fields, file);
  }

  /** GET /knowledge/documents/{documentId} (getKnowledgeDocument). */
  @Get("documents/:documentId")
  get(
    @CurrentAuth() auth: UserAuth,
    @Param("documentId", uuidParam) documentId: string,
  ): Promise<KnowledgeDocument> {
    return this.knowledge.get(auth, documentId);
  }

  /** DELETE /knowledge/documents/{documentId} (archiveKnowledgeDocument): sai da lista e da busca. */
  @Delete("documents/:documentId")
  @HttpCode(204)
  @RequirePermission("knowledge.upload", { anyScope: true })
  archive(
    @CurrentAuth() auth: UserAuth,
    @Param("documentId", uuidParam) documentId: string,
  ): Promise<void> {
    return this.knowledge.archive(auth, documentId);
  }

  /** POST /knowledge/documents/{documentId}/versions (uploadKnowledgeDocumentVersion). */
  @Post("documents/:documentId/versions")
  @HttpCode(202)
  @RequirePermission("knowledge.upload", { anyScope: true })
  @UseInterceptors(KnowledgeUploadInterceptor)
  uploadVersion(
    @CurrentAuth() auth: UserAuth,
    @Param("documentId", uuidParam) documentId: string,
    @UploadedFile() file: UploadedKnowledgeFile | undefined,
  ): Promise<KnowledgeDocument> {
    return this.knowledge.uploadVersion(auth, documentId, file);
  }

  /** POST /knowledge/search (searchKnowledge): trechos com citação de documento e versão. */
  @Post("search")
  @HttpCode(200)
  async search(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(knowledgeSearchInputSchema)) input: KnowledgeSearchInput,
  ): Promise<{ data: KnowledgeSearchHit[] }> {
    return { data: await this.knowledge.search(auth, input) };
  }
}
