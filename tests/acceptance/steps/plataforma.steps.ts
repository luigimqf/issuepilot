// RF-026 — Gestão de tenants pelo Platform Admin.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect } from "@playwright/test";
import { identityRepo } from "@issue-pilot/db";
import { fakeOrganizationId } from "@issue-pilot/integrations";
import { apiUrl } from "../../e2e/urls.js";
import { Given, PLATFORM_TOKEN, Then, When, type World } from "./fixtures.js";

const repoRoot = resolve(import.meta.dirname, "../../..");

function runScript(world: World, args: string[], token: string) {
  const result = spawnSync("pnpm", ["-s", "platform:create-tenant", ...args], {
    cwd: repoRoot,
    env: { ...process.env, API_URL: apiUrl, PLATFORM_ADMIN_TOKEN: token },
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  world.data.script = { code: result.status, out: result.stdout, err: result.stderr };
}

/** Tenant pelo slug, lido como platform_admin (o único papel que vê todos os tenants). */
async function tenantBySlug(world: World, slug: string) {
  const rows = await world.sql.begin(async (tx) => {
    await tx`set local role platform_admin`;
    return tx`select id::text, workos_organization_id from tenants where slug = ${slug}`;
  });
  return rows[0] as { id: string; workos_organization_id: string } | undefined;
}

Given("que sou Platform Admin", async ({ world }) => {
  world.data.token = PLATFORM_TOKEN;
});

When(
  /^rodo "pnpm platform:create-tenant --name (\S+) --slug (\S+) --admin (\S+)"$/,
  async ({ world }, name: string, slug: string, admin: string) => {
    world.data.slug = world.slugFor(slug);
    world.data.adminEmail = admin;
    runScript(
      world,
      ["--name", name, "--slug", world.data.slug as string, "--admin", admin],
      PLATFORM_TOKEN,
    );
  },
);

Then(
  "a organização WorkOS é criada, os 5 papéis base existem e o convite é enviado",
  async ({ world }) => {
    const script = world.data.script as { code: number; out: string; err: string };
    expect(script.err).toBe("");
    expect(script.code).toBe(0);
    const tenant = await tenantBySlug(world, world.data.slug as string);
    expect(tenant).toBeDefined();
    expect(tenant!.workos_organization_id).toBe(fakeOrganizationId(tenant!.id));
    const { roles, invitations } = await world.db.withTenant(tenant!.id, async (tx) => ({
      roles: await identityRepo.listRoles(tx),
      invitations: await identityRepo.listInvitations(tx),
    }));
    expect(roles.map((r) => r.key)).toEqual([
      "tenant_admin",
      "tech_lead",
      "po",
      "developer",
      "auditor",
    ]);
    expect(invitations).toEqual([
      expect.objectContaining({
        email: world.data.adminEmail,
        status: "pending",
        workosInvitationId: expect.stringMatching(/^inv_fake_/),
      }),
    ]);
  },
);

When(/^rodo "pnpm platform:create-tenant" sem PLATFORM_ADMIN_TOKEN válido$/, async ({ world }) => {
  world.data.slug = world.slugFor("sem-token");
  runScript(
    world,
    ["--name", "Acme", "--slug", world.data.slug as string, "--admin", "admin@acme.com"],
    "token-invalido",
  );
});

Then("vejo {string} e nada é criado", async ({ world }, message: string) => {
  const script = world.data.script as { code: number; out: string; err: string };
  expect(script.code).not.toBe(0);
  expect(script.err.trim()).toBe(message);
  expect(await tenantBySlug(world, world.data.slug as string)).toBeUndefined();
});

When(/^chamo GET \/users com o contexto de "([^"]*)"$/, async ({ world }, name: string) => {
  expect(world.tenants[name]).toBeDefined();
  await world.call("GET", "/users", { token: PLATFORM_TOKEN });
});

Given("o tenant {string} existente", async ({ world }, slug: string) => {
  await world.createTenant(slug, { slug: world.slugFor(slug) });
});

When("crio outro tenant com slug {string}", async ({ world }, slug: string) => {
  await world.call("POST", "/platform/tenants", {
    token: PLATFORM_TOKEN,
    body: { name: "Outra empresa", slug: world.slugFor(slug), adminEmail: "admin@outra.test" },
  });
});

Then("recebo {int} com a mensagem {string}", async ({ world }, status: number, message: string) => {
  expect(world.last?.status).toBe(status);
  expect(world.last?.body).toMatchObject({ message });
});

Given("que o Platform Admin suspendeu o tenant {string}", async ({ world }, name: string) => {
  const res = await world.call("PATCH", `/platform/tenants/${world.tenants[name]!.id}`, {
    token: PLATFORM_TOKEN,
    body: { status: "suspended" },
  });
  expect(res.status).toBe(200);
});

When(
  /^um usuário de "([^"]*)" chama qualquer rota, inclusive GET \/me$/,
  async ({ world }, name: string) => {
    const token = world.tenants[name]!.people.admin!.token;
    const results = [];
    for (const path of ["/me", "/tenant", "/roles", "/users", "/invitations"]) {
      results.push(await world.call("GET", path, { token }));
    }
    world.data.results = results;
  },
);

Then("recebe {int} com code {string}", async ({ world }, status: number, code: string) => {
  const results = world.data.results as Array<{ status: number; body: unknown }>;
  for (const result of results) {
    expect(result.status).toBe(status);
    expect(result.body).toMatchObject({ code });
  }
});
