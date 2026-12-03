// Provedor de identidade do console (ADR-0005). O domínio e a API dependem só desta interface;
// o WorkOS entra pelo adapter `WorkOSIdentityProvider`, e os testes usam `FakeIdentityProvider`.

export interface IdentitySession {
  /** Id do usuário no provedor (ex. `user_01H...` no WorkOS). */
  userId: string;
  /** Organização da sessão; nulo se a pessoa entrou sem organização. */
  organizationId: string | null;
}

export interface IdentityUser {
  id: string;
  email: string;
  name: string;
}

export interface IdentityProvider {
  /** Cria a organização do tenant. `externalId` é o id do tenant. */
  createOrganization(input: { name: string; externalId: string }): Promise<{ id: string }>;
  deleteOrganization(organizationId: string): Promise<void>;
  /** Convite por e-mail para entrar na organização. */
  sendInvitation(input: {
    email: string;
    organizationId: string;
    expiresInDays: number;
  }): Promise<{ id: string }>;
  revokeInvitation(invitationId: string): Promise<void>;
  /** Valida o token de sessão do console; `null` se inválido ou expirado. */
  verifySession(accessToken: string): Promise<IdentitySession | null>;
  getUser(userId: string): Promise<IdentityUser>;
}
