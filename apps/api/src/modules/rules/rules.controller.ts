import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from "@nestjs/common";
import {
  listRulesQuerySchema,
  ruleDecisionSchema,
  ruleInputSchema,
  type ListRulesQuery,
  type PageMeta,
  type Rule,
  type RuleDecision,
  type RuleInput,
  type RuleVersion,
} from "@issue-pilot/contracts";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { uuidParam } from "../../common/validation/uuid-param.pipe.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { RulesService } from "./rules.service.js";

// Nas escritas o escopo vem do corpo (POST) ou da regra gravada (PATCH, decisão): o guard barra quem não tem
// `rules.manage` em lugar nenhum e o service confere o escopo exato. As leituras seguem a visibilidade do
// projeto (qualquer usuário lê as regras de tenant).
@Controller("rules")
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  /** GET /rules (listRules): a lista da tela e, com `effectiveForRepositoryId`, o `get_rules` do MCP. */
  @Get()
  list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(listRulesQuerySchema)) query: ListRulesQuery,
  ): Promise<{ data: Rule[]; meta: PageMeta }> {
    return this.rules.list(auth, query);
  }

  /** POST /rules (createRule): ativa na versão 1. */
  @Post()
  @HttpCode(201)
  @RequirePermission("rules.manage", { anyScope: true })
  create(
    @CurrentAuth() auth: UserAuth,
    @Body(new ZodPipe(ruleInputSchema)) input: RuleInput,
  ): Promise<Rule> {
    return this.rules.create(auth, input);
  }

  /** GET /rules/{ruleId} (getRule). */
  @Get(":ruleId")
  get(@CurrentAuth() auth: UserAuth, @Param("ruleId", uuidParam) ruleId: string): Promise<Rule> {
    return this.rules.get(auth, ruleId);
  }

  /** PATCH /rules/{ruleId} (updateRule): mudança de conteúdo cria a versão seguinte. */
  @Patch(":ruleId")
  @RequirePermission("rules.manage", { anyScope: true })
  update(
    @CurrentAuth() auth: UserAuth,
    @Param("ruleId", uuidParam) ruleId: string,
    @Body(new ZodPipe(ruleInputSchema)) input: RuleInput,
  ): Promise<Rule> {
    return this.rules.update(auth, ruleId, input);
  }

  /** POST /rules/{ruleId}/decision (decideRule): aprovar, recusar ou arquivar. */
  @Post(":ruleId/decision")
  @HttpCode(200)
  @RequirePermission("rules.manage", { anyScope: true })
  decide(
    @CurrentAuth() auth: UserAuth,
    @Param("ruleId", uuidParam) ruleId: string,
    @Body(new ZodPipe(ruleDecisionSchema)) decision: RuleDecision,
  ): Promise<Rule> {
    return this.rules.decide(auth, ruleId, decision.action);
  }

  /** GET /rules/{ruleId}/versions (listRuleVersions). */
  @Get(":ruleId/versions")
  async versions(
    @CurrentAuth() auth: UserAuth,
    @Param("ruleId", uuidParam) ruleId: string,
  ): Promise<{ data: RuleVersion[] }> {
    return { data: await this.rules.versions(auth, ruleId) };
  }
}
