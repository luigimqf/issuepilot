import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import {
  scopeChangeDecisionInputSchema,
  scopeChangeListQuerySchema,
  type ScopeChange,
  type ScopeChangeDecisionInput,
} from "@issue-pilot/contracts";
import { z } from "zod";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { ScopeChangesService } from "./scope-changes.service.js";

// O projeto vem da tarefa da mudança: o guard barra quem não tem `scope_changes.approve` em lugar nenhum
// (403; o Tech Lead só a tem com `scopeChangeApprover = po_or_tech_lead`) e o service confere o projeto.
@Controller("scope-changes")
export class ScopeChangesController {
  constructor(private readonly scopeChanges: ScopeChangesService) {}

  /** GET /scope-changes (listScopeChanges): tela Aprovações pendentes. */
  @Get()
  @RequirePermission("scope_changes.approve", { anyScope: true })
  list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(scopeChangeListQuerySchema))
    query: z.output<typeof scopeChangeListQuerySchema>,
  ): Promise<{ data: ScopeChange[] }> {
    return this.scopeChanges.list(auth, query.status);
  }

  /** POST /scope-changes/{scopeChangeId}/decision (decideScopeChange). */
  @Post(":scopeChangeId/decision")
  @HttpCode(200)
  @RequirePermission("scope_changes.approve", { anyScope: true })
  decide(
    @CurrentAuth() auth: UserAuth,
    @Param("scopeChangeId", new ZodPipe(z.uuid())) scopeChangeId: string,
    @Body(new ZodPipe(scopeChangeDecisionInputSchema)) input: ScopeChangeDecisionInput,
  ): Promise<ScopeChange> {
    return this.scopeChanges.decide(auth, scopeChangeId, input);
  }
}
