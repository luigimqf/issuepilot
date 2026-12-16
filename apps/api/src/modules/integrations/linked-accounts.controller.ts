import { Controller, Delete, Get, HttpCode, Param, Post } from "@nestjs/common";
import {
  linkedAccountProviderSchema,
  type AccountLinkStart,
  type LinkedAccount,
  type LinkedAccountProvider,
} from "@issue-pilot/contracts";
import { ConsoleSessionOnly, CurrentAuth } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { LinkedAccountsService } from "./linked-accounts.service.js";

const providerParam = new ZodPipe(linkedAccountProviderSchema);

/** Contas externas do próprio usuário (feature 016). Só a sessão do console; nenhuma permissão é exigida. */
@Controller("me/linked-accounts")
@ConsoleSessionOnly()
export class LinkedAccountsController {
  constructor(private readonly accounts: LinkedAccountsService) {}

  /** GET /me/linked-accounts (listLinkedAccounts). */
  @Get()
  async list(@CurrentAuth() auth: UserAuth): Promise<{ data: LinkedAccount[] }> {
    return { data: await this.accounts.list(auth) };
  }

  /** POST /me/linked-accounts/{provider}/link (startAccountLink). A volta é a das integrações. */
  @Post(":provider/link")
  @HttpCode(200)
  start(
    @CurrentAuth() auth: UserAuth,
    @Param("provider", providerParam) provider: LinkedAccountProvider,
  ): Promise<AccountLinkStart> {
    return this.accounts.start(auth, provider);
  }

  /** DELETE /me/linked-accounts/{provider} (unlinkAccount). */
  @Delete(":provider")
  @HttpCode(204)
  unlink(
    @CurrentAuth() auth: UserAuth,
    @Param("provider", providerParam) provider: LinkedAccountProvider,
  ): Promise<void> {
    return this.accounts.unlink(auth, provider);
  }
}
