import { describe, expect, it } from "vitest";
import {
  FakeIntegrations,
  freshJiraAccessToken,
  toJiraCredentials,
  type JiraCredentialAccess,
  type JiraCredentials,
} from "../src/index.js";

const NOW = new Date("2026-12-04T12:00:00Z");

/** "Banco" em memória com trava exclusiva, como o FOR UPDATE. */
function memoryAccess(initial: JiraCredentials) {
  let stored = initial;
  let chain = Promise.resolve();
  const access: JiraCredentialAccess = {
    read: async () => stored,
    withLock: (fn) => {
      const run = chain.then(() =>
        fn(stored, async (tokens) => {
          stored = toJiraCredentials(tokens);
        }),
      );
      chain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
  return { access, stored: () => stored };
}

describe("freshJiraAccessToken", () => {
  const fake = new FakeIntegrations({
    jiraRedirectUri: "http://x/cb",
    githubRedirectUri: "http://x/gh",
    now: () => NOW,
  });

  it("token válido: não renova", async () => {
    const { access } = memoryAccess({
      accessToken: "fake-access:ok:1",
      refreshToken: "fake-refresh:ok:1",
      expiresAt: "2026-12-04T13:00:00Z",
    });
    expect(await freshJiraAccessToken(access, fake.issueTrackerAuth, () => NOW)).toBe(
      "fake-access:ok:1",
    );
  });

  it("vencendo em menos de 60 s: renova uma vez só, mesmo com chamadas simultâneas, e grava o novo par", async () => {
    const before = fake.state.refreshes.length;
    const { access, stored } = memoryAccess({
      accessToken: "fake-access:ok:1",
      refreshToken: "fake-refresh:ok:1",
      expiresAt: "2026-12-04T12:00:30Z",
    });
    const tokens = await Promise.all(
      [1, 2, 3].map(() => freshJiraAccessToken(access, fake.issueTrackerAuth, () => NOW)),
    );
    expect(new Set(tokens)).toEqual(new Set(["fake-access:ok:2"]));
    expect(fake.state.refreshes.length - before).toBe(1);
    expect(stored().refreshToken).toBe("fake-refresh:ok:2");
  });

  it("refresh recusado propaga revoked", async () => {
    const { access } = memoryAccess({
      accessToken: "fake-access:revoked:1",
      refreshToken: "fake-refresh:revoked:1",
      expiresAt: "2026-12-04T11:00:00Z",
    });
    await expect(
      freshJiraAccessToken(access, fake.issueTrackerAuth, () => NOW),
    ).rejects.toMatchObject({
      code: "revoked",
    });
  });
});
