import { Module, type DynamicModule } from "@nestjs/common";
import { HealthModule } from "./health/health.module.js";
import { InfraModule, type InfraOverrides } from "./infra/infra.module.js";
import { AuditModule } from "./modules/audit/audit.module.js";
import { CompanyProfileModule } from "./modules/company-profile/company-profile.module.js";
import { ConfigHealthModule } from "./modules/config-health/config-health.module.js";
import { IdentityModule } from "./modules/identity/identity.module.js";
import { IntegrationsModule } from "./modules/integrations/integrations.module.js";
import { IssueTemplatesModule } from "./modules/issue-templates/issue-templates.module.js";
import { KnowledgeModule } from "./modules/knowledge/knowledge.module.js";
import { ProjectsModule } from "./modules/projects/projects.module.js";
import { RulesModule } from "./modules/rules/rules.module.js";
import { FeedbackModule } from "./modules/feedback/feedback.module.js";
import { PullRequestsModule } from "./modules/pull-requests/pull-requests.module.js";
import { SpecsModule } from "./modules/specs/specs.module.js";
import { WorkflowModule } from "./modules/workflow/workflow.module.js";

@Module({})
export class AppModule {
  /** `overrides` permite aos testes injetar o fake de identidade e o DbClient. */
  static register(overrides: InfraOverrides = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [
        InfraModule.register(overrides),
        HealthModule,
        IdentityModule,
        ProjectsModule,
        CompanyProfileModule,
        IssueTemplatesModule,
        WorkflowModule,
        SpecsModule,
        PullRequestsModule,
        FeedbackModule,
        RulesModule,
        KnowledgeModule,
        IntegrationsModule,
        AuditModule,
        ConfigHealthModule,
      ],
    };
  }
}
