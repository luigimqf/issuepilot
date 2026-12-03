import { Module } from "@nestjs/common";
import { HealthModule } from "./health/health.module.js";
import { AuditModule } from "./modules/audit/audit.module.js";
import { ConfigHealthModule } from "./modules/config-health/config-health.module.js";
import { IdentityModule } from "./modules/identity/identity.module.js";
import { IntegrationsModule } from "./modules/integrations/integrations.module.js";
import { KnowledgeModule } from "./modules/knowledge/knowledge.module.js";
import { RulesModule } from "./modules/rules/rules.module.js";
import { SpecsModule } from "./modules/specs/specs.module.js";
import { WorkflowModule } from "./modules/workflow/workflow.module.js";

@Module({
  imports: [
    HealthModule,
    IdentityModule,
    WorkflowModule,
    SpecsModule,
    RulesModule,
    KnowledgeModule,
    IntegrationsModule,
    AuditModule,
    ConfigHealthModule,
  ],
})
export class AppModule {}
