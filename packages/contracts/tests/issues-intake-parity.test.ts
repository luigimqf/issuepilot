import { describe, expect, it } from "vitest";
import {
  type JsonSchema,
  loadOpenApi,
  type OpenApiOperation,
  resolvePointer,
} from "../scripts/openapi.js";
import * as contracts from "../src/index.js";
import { expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod e contracts/openapi.yaml (listagem, detalhe e status; feature 010).

const pairs: ParityPair[] = [
  ["#/components/schemas/Issue", contracts.issueSchema, "output"],
  ["#/components/schemas/IssueListSync", contracts.issueListSyncSchema, "output"],
  [ok("/issues", "get"), contracts.issueListSchema, "output"],
  [ok("/issues/{issueKey}/dor-validation", "post"), contracts.issueSchema, "output"],
];

const doc = loadOpenApi();
const schemaOf = (name: string) =>
  resolvePointer(doc, `#/components/schemas/${name}`) as JsonSchema & { required?: string[] };

describe("paridade Zod ↔ OpenAPI (feature 010)", () => {
  it.each(pairs)("%s", expectParity);

  // Spec, Feedback, PullRequest e GateRun ainda não têm schema Zod (features 011 a 014): aqui conferimos as
  // propriedades e as obrigatórias.
  it.each([
    ["IssueDetail", contracts.issueDetailSchema],
    ["IssueStatus", contracts.issueStatusSchema],
  ] as const)("%s tem as mesmas propriedades e obrigatórias", (name, zodSchema) => {
    const openApi = schemaOf(name);
    const shape = zodSchema.shape as Record<string, { isOptional(): boolean }>;
    expect(Object.keys(shape).sort()).toEqual(Object.keys(openApi.properties ?? {}).sort());
    const required = Object.entries(shape)
      .filter(([, field]) => !field.isOptional())
      .map(([key]) => key);
    expect(required.sort()).toEqual([...(openApi.required ?? [])].sort());
  });

  it("IssueDetail repete as propriedades de Issue", () => {
    const issue = Object.keys(schemaOf("Issue").properties ?? {});
    const detail = Object.keys(schemaOf("IssueDetail").properties ?? {});
    expect(detail).toEqual(expect.arrayContaining(issue));
    expect(detail.filter((key) => !issue.includes(key)).sort()).toEqual([
      "feedback",
      "pullRequest",
      "spec",
    ]);
  });

  it("os resultados da DoR e da importação são os do contrato", () => {
    const dor = schemaOf("DorResult").enum?.filter((value) => value !== null);
    expect([...contracts.DOR_RESULTS]).toEqual(dor);
    const sync = (schemaOf("IssueListSync").properties!.status as JsonSchema).enum;
    expect([...contracts.ISSUE_LIST_SYNC_STATUSES]).toEqual(sync);
  });

  it("as rotas declaram as respostas do contrato", () => {
    const responses = (path: string, method: "get" | "post") =>
      Object.keys((doc.paths[path]?.[method] as OpenApiOperation | undefined)?.responses ?? {});
    expect(responses("/issues", "get")).toEqual(expect.arrayContaining(["200", "400", "401"]));
    expect(responses("/issues/{issueKey}", "get")).toEqual(
      expect.arrayContaining(["200", "401", "404"]),
    );
    expect(responses("/issues/{issueKey}/status", "get")).toEqual(
      expect.arrayContaining(["200", "401", "404"]),
    );
    expect(responses("/issues/{issueKey}/dor-validation", "post")).toEqual(
      expect.arrayContaining(["200", "401", "403", "404", "409", "503"]),
    );
  });

  it("a consulta da lista aceita listas separadas por vírgula e recusa valor desconhecido", () => {
    const parsed = contracts.listIssuesQuerySchema.parse({ state: "ready,needs_info", type: "bug" });
    expect(parsed).toMatchObject({
      assignee: "me",
      state: ["ready", "needs_info"],
      type: ["bug"],
      page: 1,
      pageSize: 20,
    });
    expect(contracts.listIssuesQuerySchema.parse({}).state).toBeUndefined();
    expect(contracts.listIssuesQuerySchema.safeParse({ state: "pronto" }).success).toBe(false);
    expect(contracts.listIssuesQuerySchema.safeParse({ type: "epic" }).success).toBe(false);
    expect(contracts.listIssuesQuerySchema.safeParse({ assignee: "todos" }).success).toBe(false);
    expect(contracts.listIssuesQuerySchema.safeParse({ projectId: "x" }).success).toBe(false);
  });
});
