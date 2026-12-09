import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { loadOpenApi, type OpenApiOperation } from "../scripts/openapi.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (rotas da feature 003).

const pairs: ParityPair[] = [
  ["#/components/schemas/Project", contracts.projectSchema, "output"],
  ["#/components/schemas/ProjectInput", contracts.projectInputSchema, "input"],
  ["#/components/schemas/Repository", contracts.repositorySchema, "output"],
  ["#/components/schemas/ClaudeMdCheck", contracts.claudeMdCheckSchema, "output"],
  [ok("/projects", "get"), contracts.projectListSchema, "output"],
  [body("/projects", "post"), contracts.projectInputSchema, "input"],
  [ok("/projects", "post", "201"), contracts.projectSchema, "output"],
  [ok("/projects/{projectId}", "get"), contracts.projectSchema, "output"],
  [ok("/projects/{projectId}", "patch"), contracts.projectSchema, "output"],
  [ok("/projects/{projectId}/repositories", "get"), contracts.repositoryListSchema, "output"],
  [body("/projects/{projectId}/repositories", "post"), contracts.linkRepositoryInputSchema, "input"],
  [ok("/projects/{projectId}/repositories", "post", "201"), contracts.repositorySchema, "output"],
  [body("/repositories/{repositoryId}/claude-md-check", "post"), contracts.claudeMdCheckInputSchema, "input"],
  [ok("/repositories/{repositoryId}/claude-md-check", "post"), contracts.claudeMdCheckSchema, "output"],
  [ok("/integrations/git/repositories", "get"), contracts.availableGitRepositoryListSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (feature 003)", () => {
  it.each(pairs)("%s", expectParity);
});

describe("entrada de projeto", () => {
  it("nome com 2 a 120 caracteres, sem espaços nas pontas", () => {
    expect(contracts.projectInputSchema.safeParse({ name: "P" }).success).toBe(false);
    expect(contracts.projectInputSchema.safeParse({ name: "x".repeat(121) }).success).toBe(false);
    expect(contracts.projectInputSchema.parse({ name: "  Pagamentos  " }).name).toBe("Pagamentos");
  });

  it("chave do Jira em maiúsculas ou nula", () => {
    expect(contracts.projectInputSchema.safeParse({ name: "Pagamentos", issueTrackerProjectKey: "pag" }).success).toBe(false);
    expect(contracts.projectInputSchema.safeParse({ name: "Pagamentos", issueTrackerProjectKey: "PAG-1" }).success).toBe(false);
    expect(contracts.projectInputSchema.safeParse({ name: "Pagamentos", issueTrackerProjectKey: "P" }).success).toBe(false);
    expect(contracts.projectInputSchema.parse({ name: "Pagamentos", issueTrackerProjectKey: "PAG_2" }).issueTrackerProjectKey).toBe("PAG_2");
    expect(contracts.projectInputSchema.parse({ name: "Pagamentos", issueTrackerProjectKey: null }).issueTrackerProjectKey).toBeNull();
  });

  it("archived só no PATCH", () => {
    expect(contracts.projectUpdateSchema.parse({ name: "Pagamentos", archived: true }).archived).toBe(true);
    expect(contracts.projectInputSchema.parse({ name: "Pagamentos", archived: true })).not.toHaveProperty("archived");
  });

  it("includeArchived aceita true/false como texto (query)", () => {
    expect(contracts.listProjectsQuerySchema.parse({}).includeArchived).toBe(false);
    expect(contracts.listProjectsQuerySchema.parse({ includeArchived: "true" }).includeArchived).toBe(true);
    expect(contracts.listProjectsQuerySchema.parse({ includeArchived: "false" }).includeArchived).toBe(false);
    expect(contracts.listProjectsQuerySchema.safeParse({ includeArchived: "sim" }).success).toBe(false);
  });

  it("mensagens da spec ficam em PROJECT_MESSAGES", () => {
    expect(contracts.PROJECT_MESSAGES.created).toBe("Projeto criado.");
    expect(contracts.PROJECT_MESSAGES.duplicateName).toBe("Já existe um projeto com este nome.");
    expect(contracts.PROJECT_MESSAGES.duplicateKey("Pagamentos")).toBe(
      "Esta chave do Jira já está ligada ao projeto Pagamentos.",
    );
    expect(contracts.PROJECT_MESSAGES.alreadyLinked("Pagamentos")).toBe(
      "Este repositório já está vinculado ao projeto Pagamentos.",
    );
    expect(contracts.PROJECT_MESSAGES.githubNotConnected).toBe("Conecte o GitHub para vincular repositórios.");
  });
});

describe("modo content do claude-md-check (feature 008)", () => {
  it("aceita conteúdo de até 200 000 caracteres e devolve matchesValidated", () => {
    expect(contracts.claudeMdCheckInputSchema.safeParse({ content: "x".repeat(200_000) }).success).toBe(true);
    expect(contracts.claudeMdCheckInputSchema.safeParse({ content: "x".repeat(200_001) }).success).toBe(false);
    expect(contracts.claudeMdCheckInputSchema.safeParse({ commitSha: "x".repeat(65) }).success).toBe(false);
    expect(contracts.claudeMdCheckSchema.parse({ status: "valid", matchesValidated: true }).matchesValidated).toBe(true);
    expect(contracts.claudeMdCheckSchema.parse({ status: "valid", matchesValidated: null }).matchesValidated).toBeNull();
  });
});

describe("contrato da feature 003", () => {
  const doc = loadOpenApi();
  const operation = (path: string, method: string) => doc.paths[path]?.[method] as OpenApiOperation;

  it("PATCH /projects/{projectId} declara 409; vínculo e revalidação declaram 424", () => {
    expect(operation("/projects/{projectId}", "patch").responses["409"]).toBeDefined();
    expect(operation("/projects/{projectId}/repositories", "post").responses["424"]).toBeDefined();
    expect(operation("/repositories/{repositoryId}/claude-md-check", "post").responses["424"]).toBeDefined();
  });

  it("revalidação e webhook do GitHub entram na 003", () => {
    expect(operation("/repositories/{repositoryId}/claude-md-check", "post")["x-feature"]).toBe(
      "003-projetos-repositorios",
    );
    expect(operation("/webhooks/github", "post")["x-feature"]).toBe("003-projetos-repositorios");
  });
});
