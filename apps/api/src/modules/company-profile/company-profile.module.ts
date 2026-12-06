import { Module } from "@nestjs/common";
import { CompanyProfileController } from "./company-profile.controller.js";
import { CompanyProfileService } from "./company-profile.service.js";

/** Módulo `company-profile` (specs/constitution.md §2; feature 004): perfil da empresa (RF-007). */
@Module({
  controllers: [CompanyProfileController],
  providers: [CompanyProfileService],
})
export class CompanyProfileModule {}
