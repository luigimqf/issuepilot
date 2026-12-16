import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthGuard } from "../../common/guards/auth.guard.js";
import { PermissionGuard } from "../../common/guards/permission.guard.js";
import { CliAuthController } from "./cli-auth.controller.js";
import { CliTokenAuthenticator } from "./cli-token-authenticator.service.js";
import { CliTokenService } from "./cli-token.service.js";
import { DeviceFlowService } from "./device-flow.service.js";
import { FirstStepsController } from "./first-steps.controller.js";
import { FirstStepsService } from "./first-steps.service.js";
import { IdentityResolver } from "./identity-resolver.service.js";
import { InvitationAcceptance } from "./invitation-acceptance.service.js";
import { InvitationsController } from "./invitations.controller.js";
import { InvitationService } from "./invitations.service.js";
import { PlatformTenantsController } from "./platform-tenants.controller.js";
import { TenantProvisioningService } from "./tenant-provisioning.service.js";
import { TenantController } from "./tenant.controller.js";
import { TenantService } from "./tenant.service.js";
import { UserLifecycleHooks } from "./user-lifecycle.hooks.js";
import { UsersController } from "./users.controller.js";
import { UserService } from "./users.service.js";

/** Módulo de domínio `identity` (specs/constitution.md §2): sessão, tenant, usuários, papéis, convites. */
@Module({
  controllers: [
    TenantController,
    UsersController,
    InvitationsController,
    PlatformTenantsController,
    CliAuthController,
    FirstStepsController,
  ],
  providers: [
    IdentityResolver,
    InvitationAcceptance,
    InvitationService,
    TenantService,
    TenantProvisioningService,
    UserService,
    UserLifecycleHooks,
    CliTokenService,
    CliTokenAuthenticator,
    DeviceFlowService,
    FirstStepsService,
    // Guards globais, nesta ordem: autenticação → permissão.
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
  exports: [IdentityResolver, UserLifecycleHooks],
})
export class IdentityModule {}
