// Configuração única de lint do monorepo (ESLint flat config).
// As regras de "no-restricted-imports" materializam as fronteiras de arquitetura
// de specs/constitution.md §2: quebrar uma delas quebra o CI.
import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

const ormOnlyInDb = {
  group: ["drizzle-orm", "drizzle-orm/*", "drizzle-kit", "postgres", "pg"],
  message: "Todo acesso a dados passa por @issue-pilot/db; não importe o ORM/driver direto.",
};

const aiSdkOnlyInAi = {
  group: ["@anthropic-ai/*", "voyageai"],
  message: "Os SDKs de IA só entram em @issue-pilot/ai; use as interfaces do pacote (ADR-0007).",
};

const aiOnlyInWorker = {
  group: ["@issue-pilot/ai", "@issue-pilot/rules"],
  message:
    "A IA do servidor roda só no worker (ADR-0007): a API enfileira o job e o console chama a API; a chave da Claude API não sai do worker. A busca da base de conhecimento usa @issue-pilot/knowledge (ADR-0009).",
};

// packages/knowledge é o caminho da API até os embeddings (ADR-0009): se importasse o pacote de IA inteiro
// ou o motor de regras, a Claude API chegaria à API por ele.
const aiEmbeddingsOnlyInKnowledge = {
  regex: "^@issue-pilot/(ai|rules)$",
  message:
    "packages/knowledge só importa @issue-pilot/ai/embeddings (ADR-0009): a Claude API e o motor de regras ficam fora do caminho da API.",
};

const storageAndPdfOnlyInKnowledge = {
  group: ["@aws-sdk/client-s3", "unpdf", "unpdf/*"],
  message:
    "O storage S3 e a extração de PDF ficam em @issue-pilot/knowledge; use as interfaces do pacote.",
};

// O MCP server roda na máquina do dev e chama a API com o token dele (constitution.md §2): nenhum pacote
// interno além dos contratos (schemas Zod) entra no bundle do plugin.
const mcpServerOnlyContracts = {
  // Os contratos e os subcaminhos deles (`@issue-pilot/contracts/spec-hash`, o hash da spec: feature 011).
  regex: "^@issue-pilot/(?!contracts(/|$))",
  message:
    "apps/mcp-server só importa @issue-pilot/contracts: o plugin fala com o backend só pela API (constitution.md §2).",
};

const vendorsOutOfDomain = {
  group: [
    "@issue-pilot/db",
    "@issue-pilot/integrations",
    "@issue-pilot/integrations/*",
    "@issue-pilot/ai",
    "@issue-pilot/knowledge",
    "@workos-inc/*",
    "@anthropic-ai/*",
    "voyageai",
    "@octokit/*",
    "jira.js",
    "bullmq",
    "ioredis",
    "@aws-sdk/*",
    "node:fs",
    "node:fs/*",
    "node:http",
    "node:https",
    "node:net",
    "node:child_process",
  ],
  message:
    "packages/domain não faz I/O nem conhece fornecedor: receba a dependência por interface injetada.",
};

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "**/.turbo/**",
      "**/coverage/**",
      "**/next-env.d.ts",
      "playwright-report/**",
      "test-results/**",
      ".features-gen/**",
      "plugin/server/**",
      "packages/db/migrations/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: { ...globals.node },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    files: ["apps/**", "packages/**"],
    ignores: ["packages/db/**", "packages/ai/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [ormOnlyInDb, aiSdkOnlyInAi, storageAndPdfOnlyInKnowledge] },
      ],
    },
  },
  {
    files: ["apps/api/**", "apps/web/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [ormOnlyInDb, aiSdkOnlyInAi, aiOnlyInWorker, storageAndPdfOnlyInKnowledge] },
      ],
    },
  },
  {
    files: ["packages/ai/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [ormOnlyInDb, storageAndPdfOnlyInKnowledge] }],
    },
  },
  {
    files: ["packages/knowledge/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [ormOnlyInDb, aiSdkOnlyInAi, aiEmbeddingsOnlyInKnowledge] },
      ],
    },
  },
  {
    files: ["packages/db/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [aiSdkOnlyInAi, storageAndPdfOnlyInKnowledge] },
      ],
    },
  },
  {
    files: ["apps/mcp-server/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            ormOnlyInDb,
            aiSdkOnlyInAi,
            storageAndPdfOnlyInKnowledge,
            mcpServerOnlyContracts,
          ],
        },
      ],
    },
  },
  {
    files: ["packages/domain/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [ormOnlyInDb, vendorsOutOfDomain] }],
    },
  },
  {
    files: ["apps/web/**"],
    plugins: { "@next/next": nextPlugin },
    languageOptions: { globals: { ...globals.browser } },
    settings: { next: { rootDir: "apps/web/" } },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
    },
  },
  {
    // Scripts de linha de comando escrevem no stdout de propósito.
    files: ["**/scripts/**"],
    rules: { "no-console": "off" },
  },
  prettier,
);
