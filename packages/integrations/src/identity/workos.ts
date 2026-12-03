// Adapter WorkOS (ADR-0005). A sessão do console é o access token (JWT) do AuthKit,
// verificado com o JWKS público do WorkOS. Sem testes contra o WorkOS real no CI.
import { WorkOS } from "@workos-inc/node";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { IdentityProvider, IdentitySession, IdentityUser } from "./identity-provider.js";

export interface WorkOSConfig {
  apiKey?: string;
  clientId?: string;
}

export class WorkOSIdentityProvider implements IdentityProvider {
  private client?: WorkOS;
  private jwks?: ReturnType<typeof createRemoteJWKSet>;

  constructor(private readonly config: WorkOSConfig) {}

  /** Valida a configuração só no uso: o ambiente local sobe sem WorkOS (health check, docker compose). */
  private workos(): { client: WorkOS; jwks: ReturnType<typeof createRemoteJWKSet> } {
    const { apiKey, clientId } = this.config;
    if (!apiKey || !clientId) {
      throw new Error(
        "WorkOS não configurado: defina WORKOS_API_KEY e WORKOS_CLIENT_ID (veja .env.example).",
      );
    }
    this.client ??= new WorkOS(apiKey, { clientId });
    this.jwks ??= createRemoteJWKSet(new URL(this.client.userManagement.getJwksUrl(clientId)));
    return { client: this.client, jwks: this.jwks };
  }

  async createOrganization(input: { name: string; externalId: string }): Promise<{ id: string }> {
    const organization = await this.workos().client.organizations.createOrganization(
      { name: input.name, externalId: input.externalId },
      { idempotencyKey: `tenant-${input.externalId}` },
    );
    return { id: organization.id };
  }

  async deleteOrganization(organizationId: string): Promise<void> {
    await this.workos().client.organizations.deleteOrganization(organizationId);
  }

  async sendInvitation(input: {
    email: string;
    organizationId: string;
    expiresInDays: number;
  }): Promise<{ id: string }> {
    const invitation = await this.workos().client.userManagement.sendInvitation({
      email: input.email,
      organizationId: input.organizationId,
      expiresInDays: input.expiresInDays,
      locale: "pt-BR",
    });
    return { id: invitation.id };
  }

  async revokeInvitation(invitationId: string): Promise<void> {
    await this.workos().client.userManagement.revokeInvitation(invitationId);
  }

  async verifySession(accessToken: string): Promise<IdentitySession | null> {
    if (!accessToken) return null;
    const { jwks } = this.workos();
    try {
      const { payload } = await jwtVerify(accessToken, jwks);
      if (typeof payload.sub !== "string") return null;
      const organizationId = typeof payload.org_id === "string" ? payload.org_id : null;
      return { userId: payload.sub, organizationId };
    } catch {
      return null;
    }
  }

  async getUser(userId: string): Promise<IdentityUser> {
    const user = await this.workos().client.userManagement.getUser(userId);
    const name =
      user.name ?? ([user.firstName, user.lastName].filter(Boolean).join(" ") || user.email);
    return { id: user.id, email: user.email, name };
  }
}
