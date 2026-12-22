import { Inject, Injectable } from "@nestjs/common";
import { appendEvent, identityRepo, type DbClient, type EventType } from "@issue-pilot/db";
import { isInvitationExpired } from "@issue-pilot/domain";
import type { IdentityProvider, IdentitySession } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import { DB_CLIENT, IDENTITY_PROVIDER } from "../../infra/tokens.js";

type Outcome = { kind: "accepted"; userId: string } | { kind: "expired" } | { kind: "none" };

/**
 * Aceitação de convite no primeiro login: quem é membro da organização mas ainda não é User do tenant
 * entra pelo convite pendente para o seu e-mail, que vira o User e as atribuições de papel.
 */
@Injectable()
export class InvitationAcceptance {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProvider,
  ) {}

  async acceptOnFirstLogin(tenantId: string, session: IdentitySession): Promise<string> {
    const person = await this.identity.getUser(session.userId);

    // O resultado sai da transação para que a marcação de "expirado" seja gravada antes do erro.
    const outcome = await this.db.withTenant(tenantId, async (tx): Promise<Outcome> => {
      // Bloqueia o convite: dois primeiros acessos simultâneos não criam o usuário duas vezes.
      const invitation = await identityRepo.findPendingInvitationByEmail(tx, person.email);
      const existing = await identityRepo.findUserByWorkosId(tx, session.userId);
      if (existing) return { kind: "accepted", userId: existing.id };

      if (!invitation) {
        return (await identityRepo.hasExpiredInvitation(tx, person.email))
          ? { kind: "expired" }
          : { kind: "none" };
      }
      if (isInvitationExpired(invitation.expiresAt, new Date())) {
        await identityRepo.updateInvitation(tx, invitation.id, { status: "expired" });
        return { kind: "expired" };
      }

      const userId = uuidv7();
      await identityRepo.insertUser(tx, {
        id: userId,
        tenantId,
        workosUserId: session.userId,
        // O e-mail do convite (igual ao do provedor sem diferenciar maiúsculas, citext).
        email: invitation.email,
        name: person.name,
      });
      const event = (
        eventType: EventType,
        payload: Record<string, unknown>,
        projectId: string | null = null,
      ) =>
        appendEvent(tx, {
          tenantId,
          eventType,
          actorType: "user",
          actorId: userId,
          projectId,
          payload,
        });

      for (const role of invitation.roles) {
        const roleRow = await identityRepo.getRoleByKey(tx, role.roleKey);
        if (!roleRow) throw new Error(`Papel ${role.roleKey} ausente no tenant.`);
        const projectId = role.projectId ?? null;
        await identityRepo.insertAssignment(tx, {
          id: uuidv7(),
          tenantId,
          userId,
          roleId: roleRow.id,
          projectId,
          // Convite do Platform Admin (invited_by nulo): a atribuição fica em nome do próprio usuário.
          createdBy: invitation.invitedBy ?? userId,
        });
        await event(
          "role.assigned",
          { userId, roleKey: role.roleKey, projectId, invitationId: invitation.id },
          projectId,
        );
      }
      await identityRepo.updateInvitation(tx, invitation.id, { status: "accepted" });
      await event("invitation.accepted", { invitationId: invitation.id, userId });
      return { kind: "accepted", userId };
    });

    if (outcome.kind === "expired") throw ApiError.invitationExpired();
    if (outcome.kind === "none") throw ApiError.noTenant();
    return outcome.userId;
  }
}
