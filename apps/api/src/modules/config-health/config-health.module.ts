import { Module } from "@nestjs/common";
import { ConfigHealthController } from "./config-health.controller.js";
import { ConfigHealthService } from "./config-health.service.js";

/**
 * Módulo `config-health` (specs/constitution.md §2; feature 008): as checagens de saúde da configuração.
 * Exporta o service: as rotas de tarefa (features 010, 011 e 013) usam `blockingChecks` e `assertNoBlocking`.
 */
@Module({
  controllers: [ConfigHealthController],
  providers: [ConfigHealthService],
  exports: [ConfigHealthService],
})
export class ConfigHealthModule {}
