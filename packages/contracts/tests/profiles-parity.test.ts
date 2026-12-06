import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (perfis da feature 004).

const pairs: ParityPair[] = [
  ["#/components/schemas/CompanyProfile", contracts.companyProfileSchema, "output"],
  ["#/components/schemas/ProjectProfile", contracts.projectProfileSchema, "output"],
  [ok("/company-profile", "get"), contracts.companyProfileSchema, "output"],
  [body("/company-profile", "put"), contracts.companyProfileInputSchema, "input"],
  [ok("/company-profile", "put"), contracts.companyProfileSchema, "output"],
  [ok("/projects/{projectId}/profile", "get"), contracts.projectProfileSchema, "output"],
  [body("/projects/{projectId}/profile", "put"), contracts.projectProfileInputSchema, "input"],
  [ok("/projects/{projectId}/profile", "put"), contracts.projectProfileSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (perfis, feature 004)", () => {
  it.each(pairs)("%s", expectParity);
});

describe("entrada do perfil da empresa", () => {
  const parse = (value: unknown) => contracts.companyProfileInputSchema.safeParse(value);

  it("corpo vazio vira o perfil vazio", () => {
    expect(contracts.companyProfileInputSchema.parse({})).toEqual({
      companyDescription: null,
      domainGlossary: [],
      definitionOfReady: [],
      definitionOfDone: [],
      prStandard: null,
    });
  });

  it("apara espaços e transforma texto vazio em nulo", () => {
    const parsed = contracts.companyProfileInputSchema.parse({
      companyDescription: "  Fintech de repasses  ",
      prStandard: "   ",
      domainGlossary: [{ term: " Repasse ", definition: " Transferência ao lojista " }],
      definitionOfDone: [{ criterion: " Documentação atualizada " }],
    });
    expect(parsed.companyDescription).toBe("Fintech de repasses");
    expect(parsed.prStandard).toBeNull();
    expect(parsed.domainGlossary).toEqual([
      { term: "Repasse", definition: "Transferência ao lojista" },
    ]);
    expect(parsed.definitionOfDone).toEqual([{ criterion: "Documentação atualizada" }]);
  });

  it("limites de tamanho e de quantidade", () => {
    const term = { term: "t", definition: "d" };
    expect(parse({ domainGlossary: Array(200).fill(term) }).success).toBe(true);
    expect(parse({ domainGlossary: Array(201).fill(term) }).success).toBe(false);
    expect(parse({ domainGlossary: [{ term: "x".repeat(121), definition: "d" }] }).success).toBe(false);
    expect(parse({ domainGlossary: [{ term: "t", definition: "x".repeat(1001) }] }).success).toBe(false);
    expect(parse({ domainGlossary: [{ term: "  ", definition: "d" }] }).success).toBe(false);
    expect(parse({ definitionOfReady: [{ criterion: "x".repeat(300) }] }).success).toBe(true);
    expect(parse({ definitionOfReady: [{ criterion: "x".repeat(301) }] }).success).toBe(false);
    expect(parse({ definitionOfDone: Array(51).fill({ criterion: "c" }) }).success).toBe(false);
    expect(parse({ definitionOfDone: [{ criterion: " " }] }).success).toBe(false);
    expect(parse({ companyDescription: "x".repeat(5000) }).success).toBe(true);
    expect(parse({ companyDescription: "x".repeat(5001) }).success).toBe(false);
    expect(parse({ prStandard: "x".repeat(5001) }).success).toBe(false);
  });
});

describe("entrada do perfil do projeto", () => {
  it("corpo vazio vira todos os campos nulos", () => {
    expect(contracts.projectProfileInputSchema.parse({})).toEqual({
      stack: null,
      testCommand: null,
      lintCommand: null,
      typecheckCommand: null,
      buildCommand: null,
      branchConvention: null,
      commitConvention: null,
      prConvention: null,
    });
  });

  it("apara espaços, transforma vazio em nulo e respeita os limites", () => {
    const parsed = contracts.projectProfileInputSchema.parse({
      stack: " Node 20 + NestJS ",
      testCommand: "pnpm test",
      lintCommand: "",
    });
    expect(parsed.stack).toBe("Node 20 + NestJS");
    expect(parsed.testCommand).toBe("pnpm test");
    expect(parsed.lintCommand).toBeNull();
    const parse = (value: unknown) => contracts.projectProfileInputSchema.safeParse(value);
    expect(parse({ stack: "x".repeat(2001) }).success).toBe(false);
    expect(parse({ testCommand: "x".repeat(501) }).success).toBe(false);
    expect(parse({ prConvention: "x".repeat(2001) }).success).toBe(false);
  });
});

describe("textos da spec (perfis)", () => {
  it("avisos de sucesso", () => {
    expect(contracts.PROFILE_MESSAGES.companySaved).toBe("Perfil da empresa salvo.");
    expect(contracts.PROFILE_MESSAGES.projectSaved).toBe("Perfil do projeto salvo.");
  });
});

// Adendo de 2026-12-06: perfil do repositório.
const repositoryPairs: ParityPair[] = [
  ["#/components/schemas/RepositoryProfile", contracts.repositoryProfileSchema, "output"],
  ["#/components/schemas/RepositoryProfileInput", contracts.repositoryProfileInputSchema, "input"],
  [ok("/repositories/{repositoryId}/profile", "get"), contracts.repositoryProfileSchema, "output"],
  [body("/repositories/{repositoryId}/profile", "put"), contracts.repositoryProfileInputSchema, "input"],
  [ok("/repositories/{repositoryId}/profile", "put"), contracts.repositoryProfileSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (perfil do repositório)", () => {
  it.each(repositoryPairs)("%s", expectParity);
});

describe("entrada do perfil do repositório", () => {
  it("corpo vazio vira todos os campos nulos; apara e respeita os limites", () => {
    expect(contracts.repositoryProfileInputSchema.parse({})).toEqual({
      stack: null,
      testCommand: null,
      lintCommand: null,
      typecheckCommand: null,
      buildCommand: null,
    });
    const parsed = contracts.repositoryProfileInputSchema.parse({ stack: " Next.js ", lintCommand: " " });
    expect(parsed.stack).toBe("Next.js");
    expect(parsed.lintCommand).toBeNull();
    const parse = (value: unknown) => contracts.repositoryProfileInputSchema.safeParse(value);
    expect(parse({ stack: "x".repeat(2001) }).success).toBe(false);
    expect(parse({ testCommand: "x".repeat(501) }).success).toBe(false);
  });

  it("a origem do perfil efetivo é project ou repository", () => {
    expect(contracts.repositoryProfileSchema.safeParse({ source: "tenant" }).success).toBe(false);
    expect(contracts.repositoryProfileSchema.safeParse({ source: "repository" }).success).toBe(true);
  });

  it("textos da spec", () => {
    expect(contracts.PROFILE_MESSAGES.repositorySaved).toBe("Perfil do repositório salvo.");
    expect(contracts.PROFILE_MESSAGES.repositoryReset).toBe(
      "O repositório voltou a usar o perfil do projeto.",
    );
  });
});
