// T14: GET|POST /platform/tenants, PATCH /platform/tenants/{id} com TenantProvisioningService (compensação).
import { tenantListSchema, tenantSchema } from "@issue-pilot/contracts";
import { identityRepo, statusMappingsRepo } from "@issue-pilot/db";
import { fakeOrganizationId } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  PLATFORM_TOKEN,
  seedTenant,
  slugExists,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
let globex: SeededTenant;
const slug = (base: string) => `${base}-${uuidv7().slice(-8)}`;

beforeAll(async () => {
  t = await createTestApp();
  globex = await seedTenant(t.db, {
    name: "Globex",
    users: { admin: { roles: [{ roleKey: "tenant_admin" }] } },
  });
});

afterAll(async () => {
  await t?.close();
});

const asPlatform = (method: string, path: string, body?: unknown) =>
  call(t.baseUrl, method, path, { token: PLATFORM_TOKEN, body });

async function tenantData(tenantId: string) {
  return t.db.withTenant(tenantId, async (tx) => ({
    roles: await identityRepo.listRoles(tx),
    invitations: await identityRepo.listInvitations(tx),
    statusMappings: await statusMappingsRepo.listStatusMappings(tx, null),
  }));
}

describe("Platform Admin cria tenant", () => {
  it("cria a organização, o tenant com os 5 papéis base e o convite do primeiro Tenant Admin", async () => {
    const acmeSlug = slug("acme");
    const res = await asPlatform("POST", "/platform/tenants", {
      name: "Acme",
      slug: acmeSlug,
      adminEmail: "admin@acme.com",
    });
    expect(res.status).toBe(201);
    const tenant = tenantSchema.parse(res.body);
    expect(tenant).toMatchObject({
      name: "Acme",
      slug: acmeSlug,
      status: "active",
      gateIterationLimit: 3,
      scopeChangeApprover: "po_only",
    });

    expect(t.fake.organizations.get(fakeOrganizationId(tenant.id))).toEqual({
      name: "Acme",
      externalId: tenant.id,
    });
    const { roles, invitations, statusMappings } = await tenantData(tenant.id);
    // Feature 002: o tenant nasce com o mapeamento padrão só com labels `ip:<estado>` (12 estados).
    expect(statusMappings).toHaveLength(12);
    expect(
      statusMappings.every((m) => m.externalStatus === null && m.labels[0] === `ip:${m.state}`),
    ).toBe(true);
    expect(roles.map((r) => r.key)).toEqual([
      "tenant_admin",
      "tech_lead",
      "po",
      "developer",
      "auditor",
    ]);
    expect(roles.every((r) => r.isSystem)).toBe(true);
    expect(invitations).toEqual([
      expect.objectContaining({
        email: "admin@acme.com",
        status: "pending",
        invitedBy: null,
        roles: [{ roleKey: "tenant_admin", projectId: null }],
        workosInvitationId: expect.stringMatching(/^inv_fake_/),
      }),
    ]);
    expect(await eventsOf(t.db, tenant.id, "tenant.created")).toEqual([
      expect.objectContaining({
        actorType: "system",
        actorId: "platform_admin",
        payload: { slug: acmeSlug },
      }),
    ]);
    expect(await eventsOf(t.db, tenant.id, "invitation.created")).toHaveLength(1);
  });

  it("lista os tenants paginados", async () => {
    const first = tenantListSchema.parse(
      (await asPlatform("GET", "/platform/tenants?pageSize=2")).body,
    );
    expect(first.data?.length).toBeLessThanOrEqual(2);
    expect(first.meta).toMatchObject({ page: 1, pageSize: 2 });
    // A lista vem do mais antigo para o mais novo, e o banco local guarda os tenants de todas as execuções
    // (dezenas de milhares): o Globex, criado agora, está nas últimas páginas. Procurar de trás para a frente
    // acha-o em poucas chamadas; ler todas as páginas passava do prazo com os outros arquivos em paralelo.
    const pageOf = async (page: number) =>
      (
        tenantListSchema.parse(
          (await asPlatform("GET", `/platform/tenants?page=${page}&pageSize=100`)).body,
        ).data ?? []
      ).map((x) => x.id);
    // Outros arquivos de teste criam tenants em paralelo: o total pode ter crescido desde a primeira leitura.
    let page = Math.ceil(first.meta!.total / 100) + 1;
    const seen: string[][] = [];
    let found = false;
    while (page >= 1 && !found) {
      const ids = await pageOf(page);
      seen.push(ids);
      found = ids.includes(globex.id);
      page -= 1;
    }
    expect(found).toBe(true);
    // Páginas vizinhas não repetem tenant.
    const all = seen.flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("Slug em uso", () => {
  it("→ 409 com a mensagem da spec, sem criar organização", async () => {
    const organizationsBefore = t.fake.organizations.size;
    const res = await asPlatform("POST", "/platform/tenants", {
      name: "Outra",
      slug: globex.slug,
      adminEmail: "a@b.com",
    });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ code: "CONFLICT", message: "Este identificador já está em uso." });
    expect(t.fake.organizations.size).toBe(organizationsBefore);
  });
});

describe("compensação", () => {
  it("falha depois de criar a organização → organização apagada e nada gravado no banco", async () => {
    const failingSlug = slug("falha");
    t.fake.failNext("sendInvitation");
    const res = await asPlatform("POST", "/platform/tenants", {
      name: "Falha",
      slug: failingSlug,
      adminEmail: "a@falha.com",
    });
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ code: "INTERNAL_ERROR" });

    const created = [...t.fake.deletedOrganizations].at(-1)!;
    expect(created).toMatch(/^org_fake_/);
    expect(t.fake.organizations.has(created)).toBe(false);
    expect(await slugExists(t.db, failingSlug)).toBe(false);
  });
});

describe("validação e autenticação", () => {
  it("entrada inválida → 400", async () => {
    const res = await asPlatform("POST", "/platform/tenants", {
      name: "A",
      slug: "Acme Corp",
      adminEmail: "x",
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("Script de plataforma sem token válido → 401 'Token de plataforma inválido.' e nada é criado", async () => {
    const badSlug = slug("sem-token");
    for (const token of [undefined, "token-errado", globex.users.admin!.token]) {
      const res = await call(t.baseUrl, "POST", "/platform/tenants", {
        token,
        body: { name: "Sem Token", slug: badSlug, adminEmail: "a@b.com" },
      });
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ code: "UNAUTHORIZED", message: "Token de plataforma inválido." });
    }
    expect(await slugExists(t.db, badSlug)).toBe(false);
  });

  it("Platform Admin não lê dados de negócio: GET /users → 403 FORBIDDEN", async () => {
    const res = await asPlatform("GET", "/users");
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("Tenant suspenso", () => {
  it("suspender bloqueia todas as rotas dos usuários do tenant (inclusive GET /me); reativar libera", async () => {
    const token = globex.users.admin!.token;
    expect((await call(t.baseUrl, "GET", "/me", { token })).status).toBe(200);

    const res = await asPlatform("PATCH", `/platform/tenants/${globex.id}`, {
      status: "suspended",
    });
    expect(res.status).toBe(200);
    expect(tenantSchema.parse(res.body).status).toBe("suspended");
    expect((await eventsOf(t.db, globex.id, "tenant.status_changed")).at(-1)).toMatchObject({
      actorType: "system",
      payload: { from: "active", to: "suspended" },
    });

    for (const path of ["/me", "/tenant", "/roles", "/users"]) {
      const blocked = await call(t.baseUrl, "GET", path, { token });
      expect(blocked.status).toBe(403);
      expect(blocked.body).toEqual({
        code: "TENANT_SUSPENDED",
        message: "O acesso desta empresa está suspenso. Fale com o suporte do issue-pilot.",
      });
    }

    await asPlatform("PATCH", `/platform/tenants/${globex.id}`, { status: "active" });
    expect((await call(t.baseUrl, "GET", "/me", { token })).status).toBe(200);
  });

  it("tenant inexistente → 404", async () => {
    expect(
      (await asPlatform("PATCH", `/platform/tenants/${uuidv7()}`, { status: "suspended" })).status,
    ).toBe(404);
  });
});
