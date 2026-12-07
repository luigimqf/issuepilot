// Fronteiras de import (specs/constitution.md §2) aplicadas pelo lint: ORM só em packages/db;
// packages/domain sem fornecedor nem I/O.
import { resolve } from "node:path";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const eslint = new ESLint({ cwd: root });

// A primeira análise carrega a configuração inteira (typescript-eslint, plugin do Next): leva alguns segundos e
// estourava o limite de 5 s do primeiro teste. Carrega uma vez aqui, com folga, antes dos testes.
beforeAll(async () => {
  await eslint.lintText("export {};\n", { filePath: resolve(root, "apps/api/src/aquecimento.ts") });
}, 60_000);

async function restrictedImports(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: resolve(root, filePath) });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === "no-restricted-imports")
    .map((m) => m.message);
}

describe("ORM e driver só em packages/db", () => {
  it.each([
    ['import { drizzle } from "drizzle-orm/postgres-js";', "apps/api/src/exemplo.ts"],
    ['import { eq } from "drizzle-orm";', "apps/web/app/exemplo.ts"],
    ['import postgres from "postgres";', "packages/integrations/src/exemplo.ts"],
  ])("%s em %s é proibido", async (code, file) => {
    expect(await restrictedImports(`${code}\nexport {};\n`, file)).toEqual([
      expect.stringContaining("@issue-pilot/db"),
    ]);
  });

  it("packages/db pode importar o Drizzle", async () => {
    expect(
      await restrictedImports(
        'import { eq } from "drizzle-orm";\nexport { eq };\n',
        "packages/db/src/exemplo.ts",
      ),
    ).toEqual([]);
  });
});

describe("packages/domain sem fornecedor nem I/O", () => {
  it.each([
    'import { createDbClient } from "@issue-pilot/db";',
    'import { WorkOS } from "@workos-inc/node";',
    'import { readFileSync } from "node:fs";',
  ])("%s é proibido", async (code) => {
    expect(
      await restrictedImports(`${code}\nexport {};\n`, "packages/domain/src/exemplo.ts"),
    ).toHaveLength(1);
  });
});
