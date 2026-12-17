import { Module } from "@nestjs/common";
import { ConfigHealthModule } from "../config-health/config-health.module.js";
import { PlanTasksService } from "./plan-tasks.service.js";
import { SpecContextService } from "./spec-context.service.js";
import { RuleConflictChecksController, SpecsController } from "./specs.controller.js";
import { SpecsService } from "./specs.service.js";

/**
 * Módulo de domínio `specs` (specs/constitution.md §2; feature 011): contexto da tarefa para a IA do dev,
 * versões imutáveis da spec com o plano, validação de conflito com as regras e o checkpoint 1. A releitura da
 * tarefa no issue tracker e o julgamento rodam no worker; a API enfileira e espera (ADR-0014).
 */
@Module({
  imports: [ConfigHealthModule],
  controllers: [SpecsController, RuleConflictChecksController],
  providers: [SpecsService, SpecContextService, PlanTasksService],
  exports: [SpecsService],
})
export class SpecsModule {}
