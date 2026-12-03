// Adapter fake de identidade: só para testes (NODE_ENV=test). Nunca carregado em outro ambiente
// (a fábrica e o construtor recusam). O token de sessão é um JSON em base64url, sem assinatura:
// por isso o fake não pode existir fora de teste.
import { randomUUID } from "node:crypto";
import type { IdentityProvider, IdentitySession, IdentityUser } from "./identity-provider.js";

const PREFIX = "fake.";

export interface FakeSessionClaims {
  userId: string;
  organizationId: string | null;
  email: string;
  name: string;
}

/** Token de sessão aceito pelo fake (o e2e coloca no cookie do console ou no header da API). */
export function encodeFakeSessionToken(claims: FakeSessionClaims): string {
  return PREFIX + Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
}

function decodeFakeSessionToken(token: string): FakeSessionClaims | null {
  if (!token.startsWith(PREFIX)) return null;
  try {
    const claims = JSON.parse(
      Buffer.from(token.slice(PREFIX.length), "base64url").toString("utf8"),
    ) as unknown;
    if (
      claims &&
      typeof claims === "object" &&
      typeof (claims as FakeSessionClaims).userId === "string" &&
      typeof (claims as FakeSessionClaims).email === "string"
    ) {
      const c = claims as FakeSessionClaims;
      return {
        userId: c.userId,
        organizationId: c.organizationId ?? null,
        email: c.email,
        name: c.name ?? c.email,
      };
    }
  } catch {
    // token malformado
  }
  return null;
}

/** Id da organização criada pelo fake para um tenant (externalId = id do tenant). */
export function fakeOrganizationId(externalId: string): string {
  return `org_fake_${externalId}`;
}

type Method =
  "createOrganization" | "deleteOrganization" | "sendInvitation" | "revokeInvitation" | "getUser";

export class FakeIdentityProvider implements IdentityProvider {
  readonly organizations = new Map<string, { name: string; externalId: string }>();
  readonly deletedOrganizations: string[] = [];
  readonly invitations = new Map<
    string,
    { email: string; organizationId: string; revoked: boolean }
  >();
  private readonly users = new Map<string, IdentityUser>();
  private readonly failures = new Set<Method>();

  constructor(env: { NODE_ENV?: string } = process.env) {
    if (env.NODE_ENV !== "test") {
      throw new Error("FakeIdentityProvider só pode ser usado com NODE_ENV=test.");
    }
  }

  /** Faz a próxima chamada do método falhar (testes de compensação). */
  failNext(method: Method): void {
    this.failures.add(method);
  }

  private maybeFail(method: Method): void {
    if (this.failures.delete(method)) throw new Error(`Falha simulada em ${method}.`);
  }

  async createOrganization(input: { name: string; externalId: string }): Promise<{ id: string }> {
    this.maybeFail("createOrganization");
    const id = fakeOrganizationId(input.externalId);
    this.organizations.set(id, { name: input.name, externalId: input.externalId });
    return { id };
  }

  async deleteOrganization(organizationId: string): Promise<void> {
    this.maybeFail("deleteOrganization");
    this.organizations.delete(organizationId);
    this.deletedOrganizations.push(organizationId);
  }

  async sendInvitation(input: {
    email: string;
    organizationId: string;
    expiresInDays: number;
  }): Promise<{ id: string }> {
    this.maybeFail("sendInvitation");
    const id = `inv_fake_${randomUUID()}`;
    this.invitations.set(id, {
      email: input.email,
      organizationId: input.organizationId,
      revoked: false,
    });
    return { id };
  }

  async revokeInvitation(invitationId: string): Promise<void> {
    this.maybeFail("revokeInvitation");
    const invitation = this.invitations.get(invitationId);
    if (invitation) invitation.revoked = true;
  }

  async verifySession(accessToken: string): Promise<IdentitySession | null> {
    const claims = decodeFakeSessionToken(accessToken);
    if (!claims) return null;
    this.users.set(claims.userId, { id: claims.userId, email: claims.email, name: claims.name });
    return { userId: claims.userId, organizationId: claims.organizationId };
  }

  async getUser(userId: string): Promise<IdentityUser> {
    this.maybeFail("getUser");
    const user = this.users.get(userId);
    if (!user) throw new Error(`Usuário ${userId} desconhecido no fake.`);
    return user;
  }
}
