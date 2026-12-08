import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import {
  cliTokenListQuerySchema,
  type CliToken,
  type CliTokenListQuery,
  deviceApprovalInputSchema,
  deviceAuthorizationInputSchema,
  deviceCodeExchangeInputSchema,
  type CliTokenIssued,
  type DeviceApprovalInput,
  type DeviceAuthorization,
  type DeviceAuthorizationInput,
  type DeviceAuthorizationPreview,
  type DeviceCodeExchangeInput,
} from "@issue-pilot/contracts";
import {
  ClientIp,
  ConsoleSessionOnly,
  CurrentAuth,
  Public,
} from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { CliTokenService } from "./cli-token.service.js";
import { DeviceFlowService } from "./device-flow.service.js";

/** Device flow e tokens de CLI (tag `cli-auth` do contrato, RF-011). */
@Controller("cli")
export class CliAuthController {
  constructor(
    private readonly deviceFlow: DeviceFlowService,
    private readonly tokens: CliTokenService,
  ) {}

  /** POST /cli/device-authorizations (startDeviceAuthorization). */
  @Post("device-authorizations")
  @Public()
  @HttpCode(201)
  start(
    @Body(new ZodPipe(deviceAuthorizationInputSchema)) input: DeviceAuthorizationInput,
    @ClientIp() ip: string,
  ): Promise<DeviceAuthorization> {
    return this.deviceFlow.start(input, ip);
  }

  /** GET /cli/device-authorizations/{userCode} (getDeviceAuthorization). */
  @Get("device-authorizations/:userCode")
  @ConsoleSessionOnly()
  preview(
    @CurrentAuth() auth: UserAuth,
    @Param("userCode") userCode: string,
  ): Promise<DeviceAuthorizationPreview> {
    return this.deviceFlow.preview(auth, userCode);
  }

  /** POST /cli/device-authorizations/{userCode}/approve (approveDeviceAuthorization). */
  @Post("device-authorizations/:userCode/approve")
  @ConsoleSessionOnly()
  @HttpCode(204)
  approve(
    @CurrentAuth() auth: UserAuth,
    @Param("userCode") userCode: string,
    @Body(new ZodPipe(deviceApprovalInputSchema)) input: DeviceApprovalInput,
  ): Promise<void> {
    return this.deviceFlow.approve(auth, userCode, input.tenantId);
  }

  /** POST /cli/tokens (exchangeDeviceCode). */
  @Post("tokens")
  @Public()
  @HttpCode(201)
  exchange(
    @Body(new ZodPipe(deviceCodeExchangeInputSchema)) input: DeviceCodeExchangeInput,
    @ClientIp() ip: string,
  ): Promise<CliTokenIssued> {
    return this.deviceFlow.exchange(input.deviceCode, ip);
  }

  /** GET /cli/tokens (listMyCliTokens). */
  @Get("tokens")
  async list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(cliTokenListQuerySchema)) query: CliTokenListQuery,
  ): Promise<{ data: CliToken[] }> {
    return { data: await this.tokens.list(auth, query.userId) };
  }

  /** DELETE /cli/tokens/{tokenId} (revokeCliToken). */
  @Delete("tokens/:tokenId")
  @HttpCode(204)
  revoke(
    @CurrentAuth() auth: UserAuth,
    @Param("tokenId", uuidParam) tokenId: string,
  ): Promise<void> {
    return this.tokens.revoke(auth, tokenId);
  }
}
