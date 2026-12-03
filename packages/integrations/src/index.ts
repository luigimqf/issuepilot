// Interfaces IssueTrackerProvider, GitProvider, WebhookHandler, IdentityProvider e adapters.
export { createIdentityProvider } from "./identity/factory.js";
export {
  encodeFakeSessionToken,
  FakeIdentityProvider,
  fakeOrganizationId,
  type FakeSessionClaims,
} from "./identity/fake.js";
export type {
  IdentityProvider,
  IdentitySession,
  IdentityUser,
} from "./identity/identity-provider.js";
export { WorkOSIdentityProvider, type WorkOSConfig } from "./identity/workos.js";
