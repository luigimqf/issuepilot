import { Body, Controller, Get, Patch } from "@nestjs/common";
import {
  tenantSettingsInputSchema,
  type Me,
  type Role,
  type Tenant,
  type TenantSettingsInput,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { TenantService } from "./tenant.service.js";

@Controller()
export class TenantController {
  constructor(private readonly tenants: TenantService) {}

  /** GET /me (getMe). */
  @Get("me")
  me(@CurrentAuth() auth: UserAuth): Promise<Me> {
    return this.tenants.me(auth);
  }

  /** GET /tenant (getCurrentTenant). */
  @Get("tenant")
  getTenant(@CurrentAuth() auth: UserAuth): Tenant {
    return this.tenants.getTenant(auth);
  }

  /** PATCH /tenant (updateCurrentTenant) — Configurações da pipeline. */
  @Patch("tenant")
  @RequirePermission("users.manage")
  updateTenant(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(tenantSettingsInputSchema)) input: TenantSettingsInput,
  ): Promise<Tenant> {
    return this.tenants.updateSettings(auth, input);
  }

  /** GET /roles (listRoles). */
  @Get("roles")
  async listRoles(@CurrentAuth() auth: UserAuth): Promise<{ data: Role[] }> {
    return { data: await this.tenants.listRoles(auth) };
  }
}
