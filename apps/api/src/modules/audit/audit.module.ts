import { Module } from "@nestjs/common";
import { AuditController } from "./audit.controller.js";
import { AuditService } from "./audit.service.js";

/**
 * Módulo `audit` (feature 015; RF-025): leitura da trilha de eventos de domínio, com filtros, e o detalhe de um
 * evento com o que ele cita (ADR-0019). Não grava nada: os eventos nascem nos módulos de cada feature.
 */
@Module({
  controllers: [AuditController],
  providers: [AuditService],
})
export class AuditModule {}
