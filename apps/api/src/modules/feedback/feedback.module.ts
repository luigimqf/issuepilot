import { Module } from "@nestjs/common";
import { SpecsModule } from "../specs/specs.module.js";
import { FeedbackController } from "./feedback.controller.js";
import { FeedbackService } from "./feedback.service.js";
import { OverrideRequestsController, OverridesController } from "./overrides.controller.js";
import { OverridesService } from "./overrides.service.js";
import { ScopeChangesController } from "./scope-changes.controller.js";
import { ScopeChangesService } from "./scope-changes.service.js";

/**
 * Módulo `feedback` (feature 012; RF-018 a RF-020): envio de feedback com o veredito do servidor, pedidos de
 * override e mudanças de escopo, com as decisões da tela Aprovações pendentes. O julgamento roda no worker
 * (ADR-0014), e a versão que aplica um feedback liberado é salva pelo `save_spec` do módulo `specs`
 * (ADR-0015).
 */
@Module({
  imports: [SpecsModule],
  controllers: [
    FeedbackController,
    OverrideRequestsController,
    OverridesController,
    ScopeChangesController,
  ],
  providers: [FeedbackService, OverridesService, ScopeChangesService],
})
export class FeedbackModule {}
