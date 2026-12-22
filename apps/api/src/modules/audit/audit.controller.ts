import { Controller, Get, Param, Query } from "@nestjs/common";
import {
  auditEventIdSchema,
  auditEventListQuerySchema,
  type AuditActorList,
  type AuditEventDetail,
  type AuditEventList,
  type AuditEventListQuery,
} from "@issue-pilot/contracts";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { CurrentAuth, RequirePermission } from "../../common/guards/decorators.js";
import { ZodPipe } from "../../common/validation/zod.pipe.js";
import { AuditService } from "./audit.service.js";

// `anyScope`: o guard barra com 403, antes da validação da query, quem não tem `audit.read` em lugar nenhum; o
// service limita o que cada um vê ao escopo da permissão (tenant inteiro ou projetos; ADR-0019).
@Controller("audit-events")
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** GET /audit-events (listAuditEvents): tela Auditoria. */
  @Get()
  @RequirePermission("audit.read", { anyScope: true })
  list(
    @CurrentAuth() auth: UserAuth,
    @Query(new ZodPipe(auditEventListQuerySchema)) query: AuditEventListQuery,
  ): Promise<AuditEventList> {
    return this.audit.list(auth, query);
  }

  /** GET /audit-events/actors (listAuditActors). Antes de `:eventId`, para o caminho não cair nela. */
  @Get("actors")
  @RequirePermission("audit.read", { anyScope: true })
  actors(@CurrentAuth() auth: UserAuth): Promise<AuditActorList> {
    return this.audit.actors(auth);
  }

  /** GET /audit-events/{eventId} (getAuditEvent): detalhe de um evento. */
  @Get(":eventId")
  @RequirePermission("audit.read", { anyScope: true })
  get(
    @CurrentAuth() auth: UserAuth,
    @Param("eventId", new ZodPipe(auditEventIdSchema)) eventId: string,
  ): Promise<AuditEventDetail> {
    return this.audit.get(auth, eventId);
  }
}
