// T15: script `pnpm platform:create-tenant` (scripts/platform/create-tenant.ts) contra a API de teste.
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCreateTenant } from "../../../scripts/platform/create-tenant.js";
import {
  createTestApp,
  PLATFORM_TOKEN,
  slugExists as slugExistsIn,
  type TestApp,
} from "./helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(async () => {
  await t?.close();
});

function run(args: string[], env: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  return runCreateTenant(
    args,
    { API_URL: t.baseUrl, ...env },
    { out: (l) => out.push(l), err: (l) => err.push(l) },
  ).then((code) => ({ code, out: out.join("\n"), err: err.join("\n") }));
}

const slugExists = (slug: string) => slugExistsIn(t.db, slug);

describe("pnpm platform:create-tenant", () => {
  it("cria o tenant e convida o primeiro Tenant Admin", async () => {
    const slug = `acme-${uuidv7().slice(-8)}`;
    const result = await run(["--name", "Acme", "--slug", slug, "--admin", "admin@acme.com"], {
      PLATFORM_ADMIN_TOKEN: PLATFORM_TOKEN,
    });
    expect(result).toMatchObject({ code: 0, err: "" });
    expect(result.out).toContain(`Tenant "Acme" (${slug}) criado.`);
    expect(result.out).toContain("Convite enviado para admin@acme.com.");
    expect(await slugExists(slug)).toBe(true);
  });

  it.each([
    ["inválido", "token-errado"],
    ["ausente", undefined],
  ])(
    "Script de plataforma sem token válido (%s): 'Token de plataforma inválido.' e nada é criado",
    async (_, token) => {
      const slug = `sem-token-${uuidv7().slice(-8)}`;
      const result = await run(["--name", "Acme", "--slug", slug, "--admin", "admin@acme.com"], {
        PLATFORM_ADMIN_TOKEN: token,
      });
      expect(result.code).toBe(1);
      expect(result.err).toBe("Token de plataforma inválido.");
      expect(await slugExists(slug)).toBe(false);
    },
  );

  it("slug em uso: mostra a mensagem da API", async () => {
    const slug = `dup-${uuidv7().slice(-8)}`;
    const args = ["--name", "Acme", "--slug", slug, "--admin", "admin@acme.com"];
    expect((await run(args, { PLATFORM_ADMIN_TOKEN: PLATFORM_TOKEN })).code).toBe(0);
    const again = await run(args, { PLATFORM_ADMIN_TOKEN: PLATFORM_TOKEN });
    expect(again).toMatchObject({ code: 1, err: "Este identificador já está em uso." });
  });

  it("argumentos faltando: mostra o uso", async () => {
    const result = await run(["--name", "Acme"], { PLATFORM_ADMIN_TOKEN: PLATFORM_TOKEN });
    expect(result.code).toBe(2);
    expect(result.err).toContain(
      "Uso: pnpm platform:create-tenant --name <nome> --slug <slug> --admin <email>",
    );
  });

  it("API fora do ar: mensagem clara", async () => {
    const result = await run(["--name", "Acme", "--slug", "x-y", "--admin", "a@b.com"], {
      PLATFORM_ADMIN_TOKEN: PLATFORM_TOKEN,
      API_URL: "http://127.0.0.1:9/api",
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain("Não foi possível falar com a API em http://127.0.0.1:9/api");
  });
});
