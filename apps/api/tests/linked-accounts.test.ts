// Contas vinculadas pelo próprio usuário (feature 016, RF-029, ADR-0016): início, volta, troca e desvínculo, com
// o adapter fake e o Redis real.
import { Logger } from "@nestjs/common";
import {
  LINKED_ACCOUNT_MESSAGES,
  linkedAccountListSchema,
  OAUTH_BINDING_COOKIE,
} from "@issue-pilot/contracts";
import { identityRepo, integrationsRepo } from "@issue-pilot/db";
import { fakeLinkAccountName } from "@issue-pilot/integrations";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  issueCliToken,
  oauthCallback,
  seedTenant,
  startOAuth,
  type SeededTenant,
  type SeededUser,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

/** Tenant com Ana e Bia (Developers) e, salvo aviso, o Jira conectado. */
async function newTenant(jira: string | null = "fake-ok"): Promise<SeededTenant> {
  const tenant = await seedTenant(t.db, {
    name: "Acme",
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      ana: { roles: [{ roleKey: "developer" }] },
      bia: { roles: [{ roleKey: "developer" }] },
    },
  });
  if (jira) await connectJira(tenant, jira);
  return tenant;
}

async function connectJira(tenant: SeededTenant, code: string) {
  const started = await startOAuth(t.baseUrl, tenant.users.admin!.token, "jira");
  await oauthCallback(t.baseUrl, "jira", { code, state: started.state }, started.cookie);
}

async function start(user: SeededUser) {
  const res = await call<{ authorizeUrl: string; stateBinding: string }>(
    t.baseUrl,
    "POST",
    "/me/linked-accounts/jira/link",
    { token: user.token },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return {
    state: new URL(res.body.authorizeUrl).searchParams.get("state")!,
    cookie: `${OAUTH_BINDING_COOKIE}=${res.body.stateBinding}`,
  };
}

/** Volta do fornecedor: caminho e `resultado` do redirecionamento. */
async function back(params: Record<string, string>, cookie?: string) {
  const response = await oauthCallback(t.baseUrl, "jira", params, cookie);
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  return `${location.pathname}?${location.searchParams.get("resultado")}`;
}

async function link(user: SeededUser, code: string) {
  const { state, cookie } = await start(user);
  return back({ code, state }, cookie);
}

const unlink = (user: SeededUser) =>
  call(t.baseUrl, "DELETE", "/me/linked-accounts/jira", { token: user.token });

const listAccounts = async (user: SeededUser) => {
  const res = await call(t.baseUrl, "GET", "/me/linked-accounts", { token: user.token });
  expect(res.status).toBe(200);
  return linkedAccountListSchema.parse(res.body).data;
};

const userRow = (tenant: SeededTenant, name: string) =>
  t.db.withTenant(tenant.id, (tx) => identityRepo.findUserById(tx, tenant.users[name]!.id));
const accountOf = async (tenant: SeededTenant, name: string) =>
  (await userRow(tenant, name))!.issueTrackerAccountId;

const LINKED = "user.issue_tracker_account_linked";
const UNLINKED = "user.issue_tracker_account_unlinked";

describe("vincular a própria conta do Jira", () => {
  it("grava a conta e o nome, com o evento sem dado pessoal", async () => {
    const tenant = await newTenant();
    const ana = tenant.users.ana!;
    expect(await listAccounts(ana)).toEqual([
      { provider: "jira", linked: false, accountName: null, available: true },
    ]);
    expect(await link(ana, "fake-link-ok.acc-1")).toBe("/minha-conta?vinculada");
    expect(await listAccounts(ana)).toEqual([
      {
        provider: "jira",
        linked: true,
        accountName: fakeLinkAccountName("acc-1"),
        available: true,
      },
    ]);
    expect(await accountOf(tenant, "ana")).toBe("acc-1");
    expect(await accountOf(tenant, "bia")).toBeNull();
    const events = await eventsOf(t.db, tenant.id, LINKED);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorType: "user", actorId: ana.id });
    expect(events[0]!.payload).toEqual({ userId: ana.id, provider: "jira" });
  });

  it("trocar substitui a anterior, com os dois eventos; a mesma conta de novo não gera evento", async () => {
    const tenant = await newTenant();
    const ana = tenant.users.ana!;
    await link(ana, "fake-link-ok.acc-1");
    expect(await link(ana, "fake-link-ok.acc-2")).toBe("/minha-conta?vinculada");
    expect(await accountOf(tenant, "ana")).toBe("acc-2");
    const unlinked = await eventsOf(t.db, tenant.id, UNLINKED);
    expect(unlinked.map((event) => event.payload)).toEqual([
      { userId: ana.id, provider: "jira", reason: "replaced" },
    ]);
    expect(await eventsOf(t.db, tenant.id, LINKED)).toHaveLength(2);

    expect(await link(ana, "fake-link-ok.acc-2")).toBe("/minha-conta?vinculada");
    expect(await eventsOf(t.db, tenant.id, LINKED)).toHaveLength(2);
    expect(await eventsOf(t.db, tenant.id, UNLINKED)).toHaveLength(1);
  });

  it("conta que não existe no site, conta de outro usuário e cancelamento não gravam nada", async () => {
    const tenant = await newTenant();
    const { ana, bia } = tenant.users;
    await link(bia!, "fake-link-ok.acc-bia");
    await link(ana!, "fake-link-ok.acc-ana");
    expect(await link(ana!, "fake-link-other-site")).toBe("/minha-conta?outro_site");
    expect(await link(ana!, "fake-link-ok.acc-bia")).toBe("/minha-conta?em_uso");
    const { state, cookie } = await start(ana!);
    expect(await back({ error: "access_denied", state }, cookie)).toBe("/minha-conta?cancelado");
    expect(await accountOf(tenant, "ana")).toBe("acc-ana");
    expect(await eventsOf(t.db, tenant.id, LINKED)).toHaveLength(2);
    expect(await eventsOf(t.db, tenant.id, UNLINKED)).toHaveLength(0);
  });

  it("dois usuários vinculando a mesma conta ao mesmo tempo: só um fica com ela", async () => {
    const tenant = await newTenant();
    const flows = await Promise.all([start(tenant.users.ana!), start(tenant.users.bia!)]);
    const results = await Promise.all(
      flows.map(({ state, cookie }) => back({ code: "fake-link-ok.acc-1", state }, cookie)),
    );
    expect(results.sort()).toEqual(["/minha-conta?em_uso", "/minha-conta?vinculada"]);
    const owners = [await accountOf(tenant, "ana"), await accountOf(tenant, "bia")];
    expect(owners.filter((account) => account === "acc-1")).toHaveLength(1);
  });

  it("a mesma conta pode ser vinculada em outro tenant", async () => {
    for (const tenant of [await newTenant(), await newTenant()]) {
      expect(await link(tenant.users.ana!, "fake-link-ok.acc-1")).toBe("/minha-conta?vinculada");
    }
  });
});

describe("início sem o Jira pronto", () => {
  it("Jira não conectado → 409 com o texto da tela; `available` falso", async () => {
    const tenant = await newTenant(null);
    const ana = tenant.users.ana!;
    expect((await listAccounts(ana))[0]!.available).toBe(false);
    const res = await call(t.baseUrl, "POST", "/me/linked-accounts/jira/link", {
      token: ana.token,
    });
    expect(res).toMatchObject({
      status: 409,
      body: { code: "CONFLICT", message: LINKED_ACCOUNT_MESSAGES.trackerNotConnected },
    });
  });

  it("integração com erro → 424, sem mandar a pessoa à Atlassian", async () => {
    const tenant = await newTenant("fake-missing-scopes");
    const res = await call(t.baseUrl, "POST", "/me/linked-accounts/jira/link", {
      token: tenant.users.ana!.token,
    });
    expect(res).toMatchObject({
      status: 424,
      body: { message: LINKED_ACCOUNT_MESSAGES.results.erro },
    });
  });

  it("fornecedor que não é o Jira → 400", async () => {
    const tenant = await newTenant();
    for (const [method, path] of [
      ["POST", "/me/linked-accounts/github/link"],
      ["DELETE", "/me/linked-accounts/github"],
    ] as const) {
      const res = await call(t.baseUrl, method, path, { token: tenant.users.ana!.token });
      expect(res.status).toBe(400);
    }
  });
});

describe("volta que não vale", () => {
  it("sem cookie, com cookie de outro fluxo, forjada ou reusada: erro em Minha conta, sem gravar", async () => {
    const tenant = await newTenant();
    const ana = tenant.users.ana!;
    const code = "fake-link-ok.acc-1";
    const first = await start(ana);
    expect(await back({ code, state: first.state })).toBe("/minha-conta?erro");
    // O state foi consumido pela tentativa sem cookie: não serve mais nem com ele.
    expect(await back({ code, state: first.state }, first.cookie)).toBe("/minha-conta?erro");

    const [mine, other] = [await start(ana), await start(tenant.users.bia!)];
    expect(await back({ code, state: mine.state }, other.cookie)).toBe("/minha-conta?erro");
    expect(await back({ code, state: `link-${"a".repeat(43)}` }, mine.cookie)).toBe(
      "/minha-conta?erro",
    );
    expect(await accountOf(tenant, "ana")).toBeNull();
    expect(await eventsOf(t.db, tenant.id, LINKED)).toHaveLength(0);
  });

  it("um propósito nunca serve ao outro", async () => {
    const tenant = await newTenant(null);
    // State da conexão do tenant com a conta de uma pessoa: segue como conexão e falha em Integrações.
    const connection = await startOAuth(t.baseUrl, tenant.users.admin!.token, "jira");
    expect(
      await back({ code: "fake-link-ok.acc-1", state: connection.state }, connection.cookie),
    ).toBe("/integracoes?erro");
    expect(await accountOf(tenant, "admin")).toBeNull();

    // State do vínculo com o code de uma conexão: não conecta nem troca a integração.
    await connectJira(tenant, "fake-ok");
    const before = await t.db.withTenant(tenant.id, (tx) =>
      integrationsRepo.findIntegrationByProvider(tx, "jira"),
    );
    const { state, cookie } = await start(tenant.users.ana!);
    expect(await back({ code: "fake-ok", state }, cookie)).toBe("/minha-conta?erro");
    expect(
      await t.db.withTenant(tenant.id, (tx) =>
        integrationsRepo.findIntegrationByProvider(tx, "jira"),
      ),
    ).toEqual(before);
  });

  it("usuário desativado ou Jira desconectado no meio do fluxo: nada é gravado", async () => {
    const tenant = await newTenant();
    const code = "fake-link-ok.acc-1";
    const ana = await start(tenant.users.ana!);
    await call(t.baseUrl, "PATCH", `/users/${tenant.users.ana!.id}`, {
      token: tenant.users.admin!.token,
      body: { status: "deactivated" },
    });
    expect(await back({ code, state: ana.state }, ana.cookie)).toBe("/minha-conta?erro");
    expect(await accountOf(tenant, "ana")).toBeNull();

    const bia = await start(tenant.users.bia!);
    const jira = await t.db.withTenant(tenant.id, (tx) =>
      integrationsRepo.findIntegrationByProvider(tx, "jira"),
    );
    await call(t.baseUrl, "DELETE", `/integrations/${jira!.id}`, {
      token: tenant.users.admin!.token,
    });
    expect(await back({ code, state: bia.state }, bia.cookie)).toBe("/minha-conta?erro");
    expect(await accountOf(tenant, "bia")).toBeNull();
  });

  it("Atlassian fora do ar: erro, e o log não traz conta, nome, code nem state", async () => {
    const tenant = await newTenant();
    const lines: string[] = [];
    const spies = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      }),
    );
    try {
      const failed = await start(tenant.users.ana!);
      expect(await back({ code: "fake-link-error", state: failed.state }, failed.cookie)).toBe(
        "/minha-conta?erro",
      );
      const noCookie = await start(tenant.users.ana!);
      await back({ code: "fake-link-ok.acc-log", state: noCookie.state });
      await link(tenant.users.ana!, "fake-link-ok.acc-log");
      const logged = lines.join("\n");
      expect(logged).toContain("unavailable");
      expect(logged).not.toMatch(/acc-log|fake-link/);
      expect(logged).not.toContain(failed.state);
      expect(logged).not.toContain(noCookie.state);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("desvincular", () => {
  it("solta a conta e tira a pessoa do vínculo automático; repetir não gera evento", async () => {
    const tenant = await newTenant();
    const ana = tenant.users.ana!;
    await link(ana, "fake-link-ok.acc-1");
    expect((await unlink(ana)).status).toBe(204);
    expect((await unlink(ana)).status).toBe(204);
    const row = await userRow(tenant, "ana");
    expect(row).toMatchObject({ issueTrackerAccountId: null, issueTrackerAccountName: null });
    expect(row!.issueTrackerAutoLinkDisabledAt).toBeInstanceOf(Date);
    const events = await eventsOf(t.db, tenant.id, UNLINKED);
    expect(events.map((event) => event.payload)).toEqual([
      { userId: ana.id, provider: "jira", reason: "self" },
    ]);
    // Vincular de novo devolve a pessoa ao vínculo automático.
    await link(ana, "fake-link-ok.acc-1");
    expect((await userRow(tenant, "ana"))!.issueTrackerAutoLinkDisabledAt).toBeNull();
  });

  it("vale com o Jira desconectado", async () => {
    const tenant = await newTenant();
    await link(tenant.users.ana!, "fake-link-ok.acc-1");
    const [jira] = await t.db.withTenant(tenant.id, (tx) => integrationsRepo.listIntegrations(tx));
    await call(t.baseUrl, "DELETE", `/integrations/${jira!.id}`, {
      token: tenant.users.admin!.token,
    });
    expect((await unlink(tenant.users.ana!)).status).toBe(204);
    expect(await accountOf(tenant, "ana")).toBeNull();
  });
});

describe("só a sessão do console", () => {
  it("token de CLI → 403; sem login → 401", async () => {
    const tenant = await newTenant();
    const { token } = await issueCliToken(t.baseUrl, tenant.users.ana!.token);
    for (const [method, path] of [
      ["GET", "/me/linked-accounts"],
      ["POST", "/me/linked-accounts/jira/link"],
      ["DELETE", "/me/linked-accounts/jira"],
      ["GET", "/me/first-steps"],
      ["POST", "/me/first-steps/dismiss"],
      ["POST", "/me/first-steps/check_repository/acknowledge"],
    ] as const) {
      expect((await call(t.baseUrl, method, path, { token })).status, path).toBe(403);
      expect((await call(t.baseUrl, method, path)).status, path).toBe(401);
    }
  });
});
