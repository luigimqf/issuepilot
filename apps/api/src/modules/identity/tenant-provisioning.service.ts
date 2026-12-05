import { Inject, Injectable, Logger } from "@nestjs/common";
import type {
  PageMeta,
  PageQuery,
  Tenant,
  TenantCreateInput,
  TenantStatusInput,
} from "@issue-pilot/contracts";
import {
  appendEvent,
  enterTenant,
  identityRepo,
  isUniqueViolation,
  type DbClient,
  statusMappingsRepo,
} from "@issue-pilot/db";
import {
  BASE_ROLES,
  INVITATION_TTL_DAYS,
  invitationExpiresAt,
  ROLE_KEYS,
} from "@issue-pilot/domain";
import type { IdentityProvider } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import { DB_CLIENT, IDENTITY_PROVIDER } from "../../infra/tokens.js";
import { toTenant } from "./mappers.js";

export const SLUG_IN_USE = "Este identificador já está em uso.";
/** Ator dos eventos gravados pelo Platform Admin (não é um User de tenant). */
const PLATFORM_ACTOR = { actorType: "system", actorId: "platform_admin" } as const;

/**
 * Gestão de tenants pelo Platform Admin (RF-026). Criar = organização no provedor → tenant, papéis base
 * e convite do primeiro Tenant Admin numa transação → envio do convite. Se algo falhar depois de criar a
 * organização, ela é apagada (compensação) e nada fica no banco.
 */
@Injectable()
export class TenantProvisioningService {
  private readonly logger = new Logger("TenantProvisioning");

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProvider,
  ) {}

  async list(page: PageQuery): Promise<{ data: Tenant[]; meta: PageMeta }> {
    const { rows, total } = await this.db.withPlatform((tx) => identityRepo.listTenants(tx, page));
    return { data: rows.map(toTenant), meta: { page: page.page, pageSize: page.pageSize, total } };
  }

  async create(input: TenantCreateInput): Promise<Tenant> {
    if (await this.db.withPlatform((tx) => identityRepo.slugInUse(tx, input.slug))) {
      throw ApiError.conflict(SLUG_IN_USE);
    }

    const tenantId = uuidv7();
    const organization = await this.identity.createOrganization({
      name: input.name,
      externalId: tenantId,
    });
    try {
      return await this.db.withPlatform(async (tx) => {
        const tenant = await identityRepo.insertTenant(tx, {
          id: tenantId,
          name: input.name,
          slug: input.slug,
          workosOrganizationId: organization.id,
        });

        // Os dados do tenant são gravados como app_user com app.tenant_id (o platform_admin só vê `tenants`).
        await enterTenant(tx, tenantId);
        await identityRepo.insertRoles(
          tx,
          ROLE_KEYS.map((key) => ({ id: uuidv7(), tenantId, key, ...BASE_ROLES[key] })),
        );
        // Mapeamento de status padrão: labels `ip:<estado>` para os 12 estados (spec 002).
        await statusMappingsRepo.seedDefaultStatusMappings(tx, tenantId, uuidv7);
        await appendEvent(tx, {
          tenantId,
          eventType: "tenant.created",
          ...PLATFORM_ACTOR,
          payload: { slug: input.slug },
        });

        const now = new Date();
        const roles = [{ roleKey: "tenant_admin" as const, projectId: null }];
        const invitation = await identityRepo.insertInvitation(tx, {
          id: uuidv7(),
          tenantId,
          email: input.adminEmail,
          roles,
          invitedBy: null,
          createdAt: now,
          expiresAt: invitationExpiresAt(now),
        });
        const sent = await this.identity.sendInvitation({
          email: input.adminEmail,
          organizationId: organization.id,
          expiresInDays: INVITATION_TTL_DAYS,
        });
        await identityRepo.updateInvitation(tx, invitation.id, { workosInvitationId: sent.id });
        await appendEvent(tx, {
          tenantId,
          eventType: "invitation.created",
          ...PLATFORM_ACTOR,
          payload: { invitationId: invitation.id, roles },
        });
        return toTenant(tenant);
      });
    } catch (error) {
      await this.compensate(organization.id);
      if (isUniqueViolation(error, "tenants_slug_key")) throw ApiError.conflict(SLUG_IN_USE);
      throw error;
    }
  }

  private async compensate(organizationId: string): Promise<void> {
    try {
      await this.identity.deleteOrganization(organizationId);
      this.logger.warn(
        `Provisionamento falhou; organização ${organizationId} removida (compensação).`,
      );
    } catch {
      this.logger.error(
        `Provisionamento falhou e a organização ${organizationId} não foi removida: remover manualmente.`,
      );
    }
  }

  /** PATCH /platform/tenants/{id}: suspender ou reativar (evento no log do próprio tenant). */
  async updateStatus(tenantId: string, input: TenantStatusInput): Promise<Tenant> {
    return this.db.withPlatform(async (tx) => {
      const result = await identityRepo.updateTenantStatus(tx, tenantId, input.status);
      if (!result) throw ApiError.notFound("Tenant não encontrado.");
      if (result.before.status !== result.after.status) {
        await enterTenant(tx, tenantId);
        await appendEvent(tx, {
          tenantId,
          eventType: "tenant.status_changed",
          ...PLATFORM_ACTOR,
          payload: { from: result.before.status, to: result.after.status },
        });
      }
      return toTenant(result.after);
    });
  }
}
