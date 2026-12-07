import { Module } from "@nestjs/common";
import { RulesController } from "./rules.controller.js";
import { RulesService } from "./rules.service.js";

/** Módulo `rules` (specs/constitution.md §2; feature 005): regras versionadas da empresa (RF-009). */
@Module({
  controllers: [RulesController],
  providers: [RulesService],
  exports: [RulesService],
})
export class RulesModule {}
