import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import {
  invitationInputSchema,
  invitationListQuerySchema,
  type Invitation,
  type InvitationInput,
} from "@issue-pilot/contracts";
import type { z } from "zod";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { InvitationService } from "./invitations.service.js";

@Controller("invitations")
export class InvitationsController {
  constructor(private readonly invitations: InvitationService) {}

  /** GET /invitations (listInvitations). */
  @Get()
  @RequirePermission("users.manage")
  async list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(invitationListQuerySchema))
    query: z.output<typeof invitationListQuerySchema>,
  ): Promise<{ data: Invitation[] }> {
    return { data: await this.invitations.list(auth, query.status) };
  }

  /** POST /invitations (createInvitation). */
  @Post()
  @RequirePermission("users.manage")
  create(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(invitationInputSchema)) input: InvitationInput,
  ): Promise<Invitation> {
    return this.invitations.create(auth, input);
  }

  /** DELETE /invitations/{invitationId} (revokeInvitation). */
  @Delete(":invitationId")
  @HttpCode(204)
  @RequirePermission("users.manage")
  revoke(
    @CurrentAuth() auth: UserAuth,
    @Param("invitationId", uuidParam) invitationId: string,
  ): Promise<void> {
    return this.invitations.revoke(auth, invitationId);
  }
}
