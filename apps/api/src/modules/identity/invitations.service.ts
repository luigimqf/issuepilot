import { Inject, Injectable } from "@nestjs/common";
import type { Invitation, InvitationInput } from "@issue-pilot/contracts";
import {
  appendEvent,
  identityRepo,
  isUniqueViolation,
  type DbClient,
  type InvitationRow,
} from "@issue-pilot/db";
import { INVITATION_TTL_DAYS, invitationExpiresAt } from "@issue-pilot/domain";
import type { IdentityProvider } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT, IDENTITY_PROVIDER } from "../../infra/tokens.js";
import { toInvitation } from "./mappers.js";
import { UserService } from "./users.service.js";

export const DUPLICATE_INVITATION = "Já existe um convite pendente para este e-mail.";

@Injectable()
export class InvitationService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProvider,
    private readonly users: UserService,
  ) {}

  async list(auth: UserAuth, status?: InvitationRow["status"]): Promise<Invitation[]> {
    return this.db.withTenant(auth.tenantId, async (tx) =>
      (await identityRepo.listInvitations(tx, status)).map(toInvitation),
    );
  }

  /** POST /invitations: grava o convite pendente (7 dias) e o envia pelo provedor, na mesma transação. */
  async create(auth: UserAuth, input: InvitationInput): Promise<Invitation> {
    const roles = input.roles.map((r) => ({ roleKey: r.roleKey, projectId: r.projectId ?? null }));
    try {
      return await this.db.withTenant(auth.tenantId, async (tx) => {
        await this.users.assertProjects(
          tx,
          roles.flatMap((r) => (r.projectId ? [r.projectId] : [])),
        );
        if (await identityRepo.findUserByEmail(tx, input.email)) {
          throw ApiError.conflict("Esta pessoa já faz parte da empresa.");
        }
        // Pendentes vencidos deixam de bloquear um novo convite para o mesmo e-mail.
        await identityRepo.expireStaleInvitations(tx, input.email);

        const now = new Date();
        const invitation = await identityRepo.insertInvitation(tx, {
          id: uuidv7(),
          tenantId: auth.tenantId,
          email: input.email,
          roles,
          invitedBy: auth.userId,
          createdAt: now,
          expiresAt: invitationExpiresAt(now),
        });
        const sent = await this.identity.sendInvitation({
          email: input.email,
          organizationId: auth.tenant.workosOrganizationId,
          expiresInDays: INVITATION_TTL_DAYS,
        });
        const updated = await identityRepo.updateInvitation(tx, invitation.id, {
          workosInvitationId: sent.id,
        });
        await appendEvent(tx, {
          tenantId: auth.tenantId,
          eventType: "invitation.created",
          actorType: "user",
          actorId: auth.userId,
          payload: { invitationId: invitation.id, roles },
        });
        return toInvitation(updated);
      });
    } catch (error) {
      if (isUniqueViolation(error, "invitations_pending_email_key"))
        throw ApiError.conflict(DUPLICATE_INVITATION);
      throw error;
    }
  }

  /** DELETE /invitations/{id}: só convites pendentes e dentro do prazo; os demais → 404. */
  async revoke(auth: UserAuth, invitationId: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const invitation = await identityRepo.findInvitation(tx, invitationId);
      if (!invitation || invitation.status !== "pending" || invitation.expiresAt <= new Date()) {
        throw ApiError.notFound("Convite pendente não encontrado.");
      }
      if (invitation.workosInvitationId)
        await this.identity.revokeInvitation(invitation.workosInvitationId);
      await identityRepo.updateInvitation(tx, invitationId, { status: "revoked" });
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "invitation.revoked",
        actorType: "user",
        actorId: auth.userId,
        payload: { invitationId },
      });
    });
  }
}
