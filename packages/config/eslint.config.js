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
    "A IA do servidor roda só no worker (ADR-0007): a API enfileira o job e o console chama a API; a chave da Claude API não sai do worker.",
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
      "no-restricted-imports": ["error", { patterns: [ormOnlyInDb, aiSdkOnlyInAi] }],
    },
  },
  {
    files: ["apps/api/**", "apps/web/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [ormOnlyInDb, aiSdkOnlyInAi, aiOnlyInWorker] },
      ],
    },
  },
  {
    files: ["packages/ai/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [ormOnlyInDb] }],
    },
  },
  {
    files: ["packages/db/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [aiSdkOnlyInAi] }],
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
