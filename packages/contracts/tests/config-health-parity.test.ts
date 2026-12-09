import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { loadOpenApi, type OpenApiOperation } from "../scripts/openapi.js";
import { expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (feature 008).

const pairs: ParityPair[] = [
  ["#/components/schemas/HealthReport", contracts.healthReportSchema, "output"],
  ["#/components/schemas/HealthCheck", contracts.healthCheckSchema, "output"],
  [ok("/config-health", "get"), contracts.healthReportSchema, "output"],
  [
    "#/components/responses/ConfigIncomplete/content/application~1json/schema",
    contracts.configIncompleteSchema,
    "output",
  ],
];

describe("paridade Zod ↔ OpenAPI (feature 008)", () => {
  it.each(pairs)("%s", expectParity);
});

describe("GET /config-health", () => {
  const doc = loadOpenApi();
  const operation = doc.paths["/config-health"]?.get as OpenApiOperation & {
    parameters: Array<{ name: string }>;
  };

  it("declara os três parâmetros e as respostas 400, 403 e 404", () => {
    const names = operation.parameters.map((p) => p.name).sort();
    expect(names).toEqual(["pluginVersion", "projectId", "repositoryId"]);
    for (const status of ["200", "400", "401", "403", "404"]) {
      expect(operation.responses[status], status).toBeDefined();
    }
  });

  it("a query recusa repositoryId e projectId juntos", () => {
    const id = "018f4c1e-0000-7000-8000-000000000001";
    expect(contracts.configHealthQuerySchema.parse({})).toEqual({});
    expect(contracts.configHealthQuerySchema.parse({ repositoryId: id, pluginVersion: "0.2.0" })).toEqual({
      repositoryId: id,
      pluginVersion: "0.2.0",
    });
    expect(contracts.configHealthQuerySchema.safeParse({ repositoryId: id, projectId: id }).success).toBe(false);
    expect(contracts.configHealthQuerySchema.safeParse({ repositoryId: "x" }).success).toBe(false);
    expect(contracts.configHealthQuerySchema.safeParse({ pluginVersion: "x".repeat(33) }).success).toBe(false);
  });
});

describe("catálogos da saúde", () => {
  it("grupos e status têm os rótulos da spec", () => {
    expect(contracts.HEALTH_GROUPS.map((g) => contracts.HEALTH_GROUP_LABELS[g])).toEqual([
      "Autenticação e vínculo",
      "Integrações",
      "CLAUDE.md do projeto",
      "Perfil do projeto",
      "Regras e conhecimento",
      "Templates de tarefa",
      "Ambiente do plugin",
    ]);
    expect(contracts.HEALTH_STATUS_LABELS).toEqual({ ok: "ok", warning: "aviso", missing: "faltando" });
  });

  it("os grupos são os do enum do contrato", () => {
    const doc = loadOpenApi() as unknown as {
      components: { schemas: { HealthCheck: { properties: { group: { enum: string[] } } } } };
    };
    expect([...contracts.HEALTH_GROUPS]).toEqual(doc.components.schemas.HealthCheck.properties.group.enum);
  });

  it("as checagens locais estão na ordem geral e têm prioridade pela posição", () => {
    for (const check of Object.values(contracts.LOCAL_HEALTH_CHECKS)) {
      expect(contracts.HEALTH_CHECK_ORDER).toContain(check.key);
      expect(contracts.healthCheckPriority(check.key)).toBe(
        (contracts.HEALTH_CHECK_ORDER.indexOf(check.key) + 1) * 10,
      );
    }
    expect(new Set(contracts.HEALTH_CHECK_ORDER).size).toBe(contracts.HEALTH_CHECK_ORDER.length);
  });

  it("textos fixos do CLI são os da spec", () => {
    expect(contracts.CONFIG_HEALTH_MESSAGES.allReady).toBe(
      "Tudo pronto. Rode /issue-pilot:list para ver suas tarefas.",
    );
    expect(contracts.CONFIG_HEALTH_MESSAGES.blocking).toBe(
      "Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver.",
    );
    expect(contracts.CONFIG_HEALTH_MESSAGES.draftOffer).toBe(
      "Este repositório não tem CLAUDE.md. Quer que eu gere um rascunho a partir do código?",
    );
    expect(contracts.CONFIG_HEALTH_MESSAGES.draftCreated).toBe(
      "Rascunho criado em CLAUDE.md. Peça ao Tech Lead para revisar e fazer o commit.",
    );
    expect(contracts.CONFIG_HEALTH_MESSAGES.commandNotExecutable("teste", "pnpm")).toBe(
      "O comando de teste não pôde ser executado: pnpm não encontrado.",
    );
  });

  it("as 6 seções obrigatórias do CLAUDE.md (D11)", () => {
    expect(contracts.CLAUDE_MD_REQUIRED_SECTIONS).toHaveLength(6);
    expect(contracts.CLAUDE_MD_REQUIRED_SECTIONS[5]).toBe("Exemplos de referência");
  });
});
