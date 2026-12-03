import { describe, expect, it } from "vitest";
import {
  createIdentityProvider,
  encodeFakeSessionToken,
  FakeIdentityProvider,
  fakeOrganizationId,
  type IdentityProvider,
  WorkOSIdentityProvider,
} from "../src/index.js";

/**
 * Contrato de IdentityProvider: todo adapter precisa passar. Roda no CI só contra o fake
 * (nenhum teste chama o WorkOS real — specs/constitution.md §4).
 */
function describeIdentityProviderContract(
  name: string,
  setup: () => {
    provider: IdentityProvider;
    sessionToken: (s: {
      userId: string;
      organizationId: string | null;
      email: string;
      name: string;
    }) => string;
  },
) {
  describe(`contrato IdentityProvider: ${name}`, () => {
    it("cria e apaga organização", async () => {
      const { provider } = setup();
      const org = await provider.createOrganization({
        name: "Acme",
        externalId: "0190a000-0000-7000-8000-00000000000a",
      });
      expect(org.id).toEqual(expect.any(String));
      await expect(provider.deleteOrganization(org.id)).resolves.toBeUndefined();
    });

    it("envia e revoga convite", async () => {
      const { provider } = setup();
      const org = await provider.createOrganization({
        name: "Acme",
        externalId: "0190a000-0000-7000-8000-00000000000b",
      });
      const invitation = await provider.sendInvitation({
        email: "ana@acme.com",
        organizationId: org.id,
        expiresInDays: 7,
      });
      expect(invitation.id).toEqual(expect.any(String));
      await expect(provider.revokeInvitation(invitation.id)).resolves.toBeUndefined();
    });

    it("verifica sessão válida e devolve usuário e organização", async () => {
      const { provider, sessionToken } = setup();
      const token = sessionToken({
        userId: "user_ana",
        organizationId: "org_acme",
        email: "ana@acme.com",
        name: "Ana",
      });
      expect(await provider.verifySession(token)).toEqual({
        userId: "user_ana",
        organizationId: "org_acme",
      });
    });

    it("sessão sem organização", async () => {
      const { provider, sessionToken } = setup();
      const token = sessionToken({
        userId: "user_x",
        organizationId: null,
        email: "x@y.com",
        name: "X",
      });
      expect(await provider.verifySession(token)).toEqual({
        userId: "user_x",
        organizationId: null,
      });
    });

    it("sessão inválida → null", async () => {
      const { provider } = setup();
      expect(await provider.verifySession("nao-e-um-token")).toBeNull();
      expect(await provider.verifySession("")).toBeNull();
    });

    it("busca o usuário da sessão", async () => {
      const { provider, sessionToken } = setup();
      await provider.verifySession(
        sessionToken({
          userId: "user_bia",
          organizationId: "org_acme",
          email: "bia@acme.com",
          name: "Bia",
        }),
      );
      expect(await provider.getUser("user_bia")).toEqual({
        id: "user_bia",
        email: "bia@acme.com",
        name: "Bia",
      });
    });
  });
}

describeIdentityProviderContract("fake", () => ({
  provider: new FakeIdentityProvider(),
  sessionToken: encodeFakeSessionToken,
}));

describe("FakeIdentityProvider", () => {
  it("id da organização é derivado do externalId (o e2e calcula o mesmo valor)", async () => {
    const fake = new FakeIdentityProvider();
    const org = await fake.createOrganization({ name: "Acme", externalId: "t-1" });
    expect(org.id).toBe(fakeOrganizationId("t-1"));
    expect(fake.organizations.get(org.id)).toEqual({ name: "Acme", externalId: "t-1" });
  });

  it("registra a compensação (organização apagada)", async () => {
    const fake = new FakeIdentityProvider();
    const org = await fake.createOrganization({ name: "Acme", externalId: "t-2" });
    await fake.deleteOrganization(org.id);
    expect(fake.organizations.has(org.id)).toBe(false);
    expect(fake.deletedOrganizations).toContain(org.id);
  });

  it("falha simulada na próxima chamada de um método", async () => {
    const fake = new FakeIdentityProvider();
    fake.failNext("sendInvitation");
    await expect(
      fake.sendInvitation({ email: "a@b.com", organizationId: "org", expiresInDays: 7 }),
    ).rejects.toThrow();
    await expect(
      fake.sendInvitation({ email: "a@b.com", organizationId: "org", expiresInDays: 7 }),
    ).resolves.toBeDefined();
  });

  it("só funciona com NODE_ENV=test", () => {
    expect(() => new FakeIdentityProvider({ NODE_ENV: "production" })).toThrow(/NODE_ENV=test/);
  });
});

describe("createIdentityProvider", () => {
  it("fake com NODE_ENV=test", () => {
    expect(createIdentityProvider({ IDENTITY_PROVIDER: "fake", NODE_ENV: "test" })).toBeInstanceOf(
      FakeIdentityProvider,
    );
  });

  it.each(["development", "production", undefined])("recusa fake com NODE_ENV=%s", (nodeEnv) => {
    expect(() => createIdentityProvider({ IDENTITY_PROVIDER: "fake", NODE_ENV: nodeEnv })).toThrow(
      "IDENTITY_PROVIDER=fake só é permitido com NODE_ENV=test.",
    );
  });

  it("workos por padrão", () => {
    expect(createIdentityProvider({ NODE_ENV: "production" })).toBeInstanceOf(
      WorkOSIdentityProvider,
    );
  });

  it("recusa provedor desconhecido", () => {
    expect(() => createIdentityProvider({ IDENTITY_PROVIDER: "keycloak" })).toThrow(/desconhecido/);
  });

  it("WorkOS sem credenciais falha só ao usar, com mensagem clara", async () => {
    const provider = createIdentityProvider({ IDENTITY_PROVIDER: "workos" });
    await expect(provider.getUser("user_x")).rejects.toThrow(/WORKOS_API_KEY/);
  });
});
