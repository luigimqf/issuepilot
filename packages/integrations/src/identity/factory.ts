import { FakeIdentityProvider } from "./fake.js";
import type { IdentityProvider } from "./identity-provider.js";
import { WorkOSIdentityProvider } from "./workos.js";

type Env = Partial<
  Record<"IDENTITY_PROVIDER" | "NODE_ENV" | "WORKOS_API_KEY" | "WORKOS_CLIENT_ID", string>
>;

/**
 * Escolhe o provedor de identidade por `IDENTITY_PROVIDER` (workos | fake).
 * O fake só é aceito com NODE_ENV=test; em qualquer outro ambiente a API não sobe.
 */
export function createIdentityProvider(env: Env = process.env): IdentityProvider {
  const kind = env.IDENTITY_PROVIDER || "workos";
  if (kind === "fake") {
    if (env.NODE_ENV !== "test")
      throw new Error("IDENTITY_PROVIDER=fake só é permitido com NODE_ENV=test.");
    return new FakeIdentityProvider(env);
  }
  if (kind === "workos") {
    return new WorkOSIdentityProvider({
      apiKey: env.WORKOS_API_KEY,
      clientId: env.WORKOS_CLIENT_ID,
    });
  }
  throw new Error(`IDENTITY_PROVIDER desconhecido: ${kind} (use workos ou fake).`);
}
