import { Body, Controller, Get, Param, Patch, Post, Query } from "@nestjs/common";
import {
  pageQuerySchema,
  tenantCreateInputSchema,
  tenantStatusInputSchema,
  type PageMeta,
  type PageQuery,
  type Tenant,
  type TenantCreateInput,
  type TenantStatusInput,
} from "@issue-pilot/contracts";
import { PlatformOnly } from "../../common/guards/decorators.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { TenantProvisioningService } from "./tenant-provisioning.service.js";

/** Rotas do Platform Admin: aceitam só o PLATFORM_ADMIN_TOKEN (security scheme platformToken). */
@Controller("platform/tenants")
@PlatformOnly()
export class PlatformTenantsController {
  constructor(private readonly provisioning: TenantProvisioningService) {}

  /** GET /platform/tenants (listTenants). */
  @Get()
  list(
    @Query(new ZodPipe(pageQuerySchema)) page: PageQuery,
  ): Promise<{ data: Tenant[]; meta: PageMeta }> {
    return this.provisioning.list(page);
  }

  /** POST /platform/tenants (createTenant). */
  @Post()
  create(@Body(new ZodPipe(tenantCreateInputSchema)) input: TenantCreateInput): Promise<Tenant> {
    return this.provisioning.create(input);
  }

  /** PATCH /platform/tenants/{tenantId} (updateTenantStatus). */
  @Patch(":tenantId")
  updateStatus(
    @Param("tenantId", uuidParam) tenantId: string,
    @Body(new ZodPipe(tenantStatusInputSchema)) input: TenantStatusInput,
  ): Promise<Tenant> {
    return this.provisioning.updateStatus(tenantId, input);
  }
}
