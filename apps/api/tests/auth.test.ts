// T09/T10: trava do adapter fake, formato de erro, autenticação, token de plataforma e RBAC.
import { Controller, Get, Param, Patch } from "@nestjs/common";
import { errorSchema } from "@issue-pilot/contracts";
import { identityRepo } from "@issue-pilot/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { DB_CLIENT } from "../src/infra/tokens.js";
import { Inject } from "@nestjs/common";
import type { DbClient } from "@issue-pilot/db";
import { ApiError } from "../src/common/errors/api-error.js";
import { CurrentAuth, PlatformOnly, RequirePermission } from "../src/common/guards/decorators.js";
import type { UserAuth } from "../src/common/guards/auth.types.js";
import {
  call,
  createTestApp,
  PLATFORM_TOKEN,
  seedTenant,
  sessionToken,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

/** Controller de sonda, só nos testes: exercita os guards sem depender das rotas das próximas tarefas. */
@Controller("test-probe")
class ProbeController {
  constructor(@Inject(DB_CLIENT) private readonly db: DbClient) {}

  @Get("authenticated")
  authenticated(@CurrentAuth() auth: UserAuth) {
    return { tenantId: auth.tenantId, userId: auth.userId };
  }

  @Get("users-manage")
  @RequirePermission("users.manage")
  usersManage() {
    return { ok: true };
  }

  @Get("projects/:projectId/pipeline")
  @RequirePermission("pipeline.execute", { projectParam: "projectId" })
  pipeline() {
    return { ok: true };
  }

  @Patch("users/:userId")
  @RequirePermission("users.manage")
  async user(@CurrentAuth() auth: UserAuth, @Param("userId") userId: string) {
    const user = await this.db.withTenant(auth.tenantId, (tx) =>
      identityRepo.findUserById(tx, userId),
    );
    if (!user) throw ApiError.notFound();
    return { id: user.id };
  }

  @Get("platform")
  @PlatformOnly()
  platform() {
    return { ok: true };
  }
}

describe("T09 — a API recusa subir com IDENTITY_PROVIDER=fake fora de NODE_ENV=test", () => {
  it.each(["development", "production"])("NODE_ENV=%s", async (nodeEnv) => {
    const previous = { ...process.env };
    process.env.NODE_ENV = nodeEnv;
    process.env.IDENTITY_PROVIDER = "fake";
    try {
      await expect(createApp({ logger: false })).rejects.toThrow(
        "IDENTITY_PROVIDER=fake só é permitido com NODE_ENV=test.",
      );
    } finally {
      process.env.NODE_ENV = previous.NODE_ENV;
      process.env.IDENTITY_PROVIDER = previous.IDENTITY_PROVIDER;
    }
  });
});

describe("T10 — guards e formato de erro", () => {
  let t: TestApp;
  let acme: SeededTenant;
  let globex: SeededTenant;

  beforeAll(async () => {
    t = await createTestApp({ controllers: [ProbeController] });
    acme = await seedTenant(t.db, {
      name: "Acme",
      projects: ["Pagamentos", "Checkout"],
      users: {
        admin: { roles: [{ roleKey: "tenant_admin" }] },
        lead: { roles: [{ roleKey: "tech_lead" }] },
        dev: { roles: [{ roleKey: "developer", project: "Pagamentos" }] },
        ex: { roles: [{ roleKey: "tenant_admin" }], status: "deactivated" },
      },
    });
    globex = await seedTenant(t.db, {
      name: "Globex",
      users: { admin: { roles: [{ roleKey: "tenant_admin" }] } },
    });
  });

  afterAll(async () => {
    await t?.close();
  });

  const get = (path: string, token?: string) => call(t.baseUrl, "GET", path, { token });

  describe("401", () => {
    it("sem token", async () => {
      const res = await get("/test-probe/authenticated");
      expect(res.status).toBe(401);
      expect(errorSchema.parse(res.body)).toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("token de sessão inválido", async () => {
      const res = await get("/test-probe/authenticated", "lixo");
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("rota de plataforma sem token ou com token errado", async () => {
      for (const token of [undefined, "token-errado", acme.users.admin!.token]) {
        const res = await get("/test-probe/platform", token);
        expect(res.status).toBe(401);
        expect(res.body).toEqual({
          code: "UNAUTHORIZED",
          message: "Token de plataforma inválido.",
        });
      }
    });
  });

  describe("autenticado", () => {
    it("resolve tenant e usuário pela sessão", async () => {
      const res = await get("/test-probe/authenticated", acme.users.admin!.token);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ tenantId: acme.id, userId: acme.users.admin!.id });
    });

    it("token de plataforma aceito só em /platform/*", async () => {
      expect((await get("/test-probe/platform", PLATFORM_TOKEN)).status).toBe(200);
    });
  });

  describe("403", () => {
    it("token de plataforma fora de /platform/* → FORBIDDEN", async () => {
      const res = await get("/test-probe/authenticated", PLATFORM_TOKEN);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: "FORBIDDEN" });
    });

    it("sem a permissão → FORBIDDEN", async () => {
      const res = await get("/test-probe/users-manage", acme.users.lead!.token);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: "FORBIDDEN" });
    });

    it("permissão restrita a outro projeto → FORBIDDEN quando enxerga o projeto, NOT_FOUND quando não", async () => {
      const dev = acme.users.dev!.token;
      expect(
        (await get(`/test-probe/projects/${acme.projects.Pagamentos}/pipeline`, dev)).status,
      ).toBe(200);
      const other = await get(`/test-probe/projects/${acme.projects.Checkout}/pipeline`, dev);
      expect(other.status).toBe(404);
      expect(other.body).toMatchObject({ code: "NOT_FOUND" });
      // Tech Lead tem pipeline.execute no tenant inteiro; Admin enxerga o projeto mas não tem a permissão.
      expect(
        (
          await get(
            `/test-probe/projects/${acme.projects.Checkout}/pipeline`,
            acme.users.lead!.token,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await get(
            `/test-probe/projects/${acme.projects.Checkout}/pipeline`,
            acme.users.admin!.token,
          )
        ).status,
      ).toBe(403);
    });

    it("autenticado no WorkOS sem organização → NO_TENANT", async () => {
      const res = await get(
        "/test-probe/authenticated",
        sessionToken({ organizationId: null, email: "x@y.com" }),
      );
      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        code: "NO_TENANT",
        message: "Você ainda não foi convidado para nenhuma empresa.",
      });
    });

    it("organização sem tenant → NO_TENANT", async () => {
      const res = await get(
        "/test-probe/authenticated",
        sessionToken({ organizationId: "org_sem_tenant", email: "x@y.com" }),
      );
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: "NO_TENANT" });
    });

    it("membro da organização sem User e sem convite → NO_TENANT", async () => {
      const res = await get(
        "/test-probe/authenticated",
        sessionToken({ organizationId: acme.orgId, email: "nada@acme.test" }),
      );
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: "NO_TENANT" });
    });

    it("usuário desativado → FORBIDDEN", async () => {
      const res = await get("/test-probe/authenticated", acme.users.ex!.token);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: "FORBIDDEN" });
    });
  });

  describe("404", () => {
    it("recurso de outro tenant pelo id", async () => {
      const res = await call(t.baseUrl, "PATCH", `/test-probe/users/${globex.users.admin!.id}`, {
        token: acme.users.admin!.token,
      });
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ code: "NOT_FOUND" });
    });

    it("o mesmo recurso no próprio tenant", async () => {
      const res = await call(t.baseUrl, "PATCH", `/test-probe/users/${acme.users.lead!.id}`, {
        token: acme.users.admin!.token,
      });
      expect(res.status).toBe(200);
    });

    it("rota inexistente no formato Error", async () => {
      const res = await get("/rota-que-nao-existe", acme.users.admin!.token);
      expect(res.status).toBe(404);
      expect(errorSchema.parse(res.body).code).toBe("NOT_FOUND");
    });
  });

  it("health continua público", async () => {
    expect((await get("/health")).status).toBe(200);
  });
});
