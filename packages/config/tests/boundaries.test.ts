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

describe("IA do servidor (ADR-0007 e ADR-0009)", () => {
  it.each([
    ['import { createAiClients } from "@issue-pilot/ai";', "apps/api/src/exemplo.ts"],
    ['import { createEmbedder } from "@issue-pilot/ai/embeddings";', "apps/api/src/exemplo.ts"],
    ['import { checkRuleConsistency } from "@issue-pilot/rules";', "apps/api/src/exemplo.ts"],
    ['import { createAiClients } from "@issue-pilot/ai";', "apps/web/app/exemplo.ts"],
    ['import Anthropic from "@anthropic-ai/sdk";', "apps/worker/src/exemplo.ts"],
    ['import Anthropic from "@anthropic-ai/sdk";', "packages/knowledge/src/exemplo.ts"],
  ])("%s em %s é proibido", async (code, file) => {
    expect(await restrictedImports(`${code}\nexport {};\n`, file)).toHaveLength(1);
  });

  it("a API chega aos embeddings por @issue-pilot/knowledge", async () => {
    expect(
      await restrictedImports(
        'import { searchKnowledge } from "@issue-pilot/knowledge";\nexport { searchKnowledge };\n',
        "apps/api/src/exemplo.ts",
      ),
    ).toEqual([]);
  });

  it("packages/knowledge só importa o subcaminho de embeddings de @issue-pilot/ai", async () => {
    expect(
      await restrictedImports(
        'import { createEmbedder } from "@issue-pilot/ai/embeddings";\nexport { createEmbedder };\n',
        "packages/knowledge/src/exemplo.ts",
      ),
    ).toEqual([]);
    expect(
      await restrictedImports(
        'import { createAiClients } from "@issue-pilot/ai";\nexport { createAiClients };\n',
        "packages/knowledge/src/exemplo.ts",
      ),
    ).toEqual([expect.stringContaining("ADR-0009")]);
    expect(
      await restrictedImports(
        'import { suggestRulesFromDocument } from "@issue-pilot/rules";\nexport {};\n',
        "packages/knowledge/src/exemplo.ts",
      ),
    ).toEqual([expect.stringContaining("ADR-0009")]);
  });

  it("a varredura de segredos vive no domínio: packages/ai e a API a importam de lá (feature 011)", async () => {
    for (const file of ["packages/ai/src/exemplo.ts", "apps/api/src/exemplo.ts"]) {
      expect(
        await restrictedImports(
          'import { redactSecrets } from "@issue-pilot/domain";\nexport { redactSecrets };\n',
          file,
        ),
      ).toEqual([]);
    }
    // O domínio continua sem conhecer o pacote de IA.
    expect(
      await restrictedImports(
        'import { redactSecrets } from "@issue-pilot/ai";\nexport { redactSecrets };\n',
        "packages/domain/src/exemplo.ts",
      ),
    ).toHaveLength(1);
  });

  it("o worker e packages/rules usam o pacote inteiro", async () => {
    for (const file of ["apps/worker/src/exemplo.ts", "packages/rules/src/exemplo.ts"]) {
      expect(
        await restrictedImports(
          'import { createAiClients } from "@issue-pilot/ai";\nexport { createAiClients };\n',
          file,
        ),
      ).toEqual([]);
    }
  });
});

describe("storage e extração de PDF só em packages/knowledge", () => {
  it.each([
    ['import { S3Client } from "@aws-sdk/client-s3";', "apps/api/src/exemplo.ts"],
    ['import { S3Client } from "@aws-sdk/client-s3";', "apps/worker/src/exemplo.ts"],
    ['import { extractText } from "unpdf";', "apps/worker/src/exemplo.ts"],
    ['import { extractText } from "unpdf";', "packages/rules/src/exemplo.ts"],
  ])("%s em %s é proibido", async (code, file) => {
    expect(await restrictedImports(`${code}\nexport {};\n`, file)).toEqual([
      expect.stringContaining("@issue-pilot/knowledge"),
    ]);
  });

  it("packages/knowledge pode importar os dois; o KMS continua liberado em integrations", async () => {
    expect(
      await restrictedImports(
        'import { S3Client } from "@aws-sdk/client-s3";\nimport { extractText } from "unpdf";\nexport { S3Client, extractText };\n',
        "packages/knowledge/src/exemplo.ts",
      ),
    ).toEqual([]);
    expect(
      await restrictedImports(
        'import { KMSClient } from "@aws-sdk/client-kms";\nexport { KMSClient };\n',
        "packages/integrations/src/exemplo.ts",
      ),
    ).toEqual([]);
  });
});

describe("apps/mcp-server só fala com a API (feature 007)", () => {
  it.each([
    'import { createDbClient } from "@issue-pilot/db";',
    'import { can } from "@issue-pilot/domain";',
    'import { createIntegrationProviders } from "@issue-pilot/integrations";',
    'import { createAiClients } from "@issue-pilot/ai";',
    'import { createEmbedder } from "@issue-pilot/ai/embeddings";',
    'import { searchKnowledge } from "@issue-pilot/knowledge";',
    'import { checkRuleConsistency } from "@issue-pilot/rules";',
  ])("%s é proibido", async (code) => {
    expect(
      await restrictedImports(`${code}\nexport {};\n`, "apps/mcp-server/src/exemplo.ts"),
    ).toEqual([expect.stringContaining("@issue-pilot/contracts")]);
  });

  it("pode importar o subcaminho do hash da spec dos contratos, e nada parecido de outro pacote (feature 011)", async () => {
    expect(
      await restrictedImports(
        'import { specContentSha256 } from "@issue-pilot/contracts/spec-hash";\nexport { specContentSha256 };\n',
        "apps/mcp-server/src/exemplo.ts",
      ),
    ).toEqual([]);
    expect(
      await restrictedImports(
        'import { x } from "@issue-pilot/contracts-extra";\nexport { x };\n',
        "apps/mcp-server/src/exemplo.ts",
      ),
    ).toHaveLength(1);
  });

  it("pode importar os contratos e o SDK de MCP", async () => {
    const code = [
      'import { meSchema } from "@issue-pilot/contracts";',
      'import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";',
      "export { meSchema, McpServer };",
      "",
    ].join("\n");
    expect(await restrictedImports(code, "apps/mcp-server/src/exemplo.ts")).toEqual([]);
  });
});
