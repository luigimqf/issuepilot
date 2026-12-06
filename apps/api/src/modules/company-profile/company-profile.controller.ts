import { Body, Controller, Get, Put } from "@nestjs/common";
import {
  companyProfileInputSchema,
  type CompanyProfile,
  type CompanyProfileInput,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { CompanyProfileService } from "./company-profile.service.js";

@Controller("company-profile")
export class CompanyProfileController {
  constructor(private readonly profile: CompanyProfileService) {}

  /** GET /company-profile (getCompanyProfile): qualquer usuário do tenant. */
  @Get()
  get(@CurrentAuth() auth: UserAuth): Promise<CompanyProfile> {
    return this.profile.get(auth);
  }

  /** PUT /company-profile (putCompanyProfile): `company_profile.manage` no tenant inteiro. */
  @Put()
  @RequirePermission("company_profile.manage")
  put(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(companyProfileInputSchema)) input: CompanyProfileInput,
  ): Promise<CompanyProfile> {
    return this.profile.replace(auth, input);
  }
}
