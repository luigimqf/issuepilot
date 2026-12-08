import { Module } from "@nestjs/common";
import { KnowledgeController } from "./knowledge.controller.js";
import { KnowledgeService } from "./knowledge.service.js";
import { KnowledgeUploadInterceptor } from "./upload.interceptor.js";

/** Módulo `knowledge` (specs/constitution.md §2; feature 006): base de conhecimento da empresa (RF-010). */
@Module({
  controllers: [KnowledgeController],
  providers: [KnowledgeService, KnowledgeUploadInterceptor],
  exports: [KnowledgeService],
})
export class KnowledgeModule {}
