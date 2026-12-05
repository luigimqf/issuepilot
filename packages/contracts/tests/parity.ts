// Helpers do teste de paridade entre os schemas Zod e contracts/openapi.yaml.
// Compara tipos (inclusive nulo), enums, propriedades, obrigatórios, formatos, limites e padrões.
import { expect } from "vitest";
import { z } from "zod";
import { type JsonSchema, loadOpenApi, resolvePointer } from "../scripts/openapi.js";

export type ParityPair = [string, z.ZodType, "input" | "output"];

const doc = loadOpenApi();

export const body = (path: string, method: string) =>
  `#/paths/${path.replaceAll("/", "~1")}/${method}/requestBody/content/application~1json/schema`;
export const ok = (path: string, method: string, status = "200") =>
  `#/paths/${path.replaceAll("/", "~1")}/${method}/responses/${status}/content/application~1json/schema`;

type Shape = {
  types: string[];
  enum?: string[];
  format?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  required?: string[];
  properties?: Record<string, Shape>;
  items?: Shape;
};

const SAFE_INT = Number.MAX_SAFE_INTEGER;

function deref(schema: JsonSchema): JsonSchema {
  let current = schema;
  while (current.$ref) current = resolvePointer(doc, current.$ref) as JsonSchema;
  return current;
}

/** Normaliza um JSON Schema (do OpenAPI ou gerado do Zod) para uma forma comparável. */
function shape(raw: JsonSchema, compareFormatPattern: boolean): Shape {
  let schema = deref(raw);
  const types = new Set<string>();
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants) {
    const nonNull = variants.map(deref).filter((v) => v.type !== "null");
    if (variants.length !== nonNull.length) types.add("null");
    if (nonNull.length !== 1) throw new Error(`união não suportada: ${JSON.stringify(schema)}`);
    schema = nonNull[0]!;
  }
  for (const t of [schema.type ?? []].flat()) types.add(t);
  const result: Shape = { types: [...types].sort() };
  const enumValues = schema.enum?.filter((v) => v !== null).map(String);
  if (enumValues) result.enum = enumValues.sort();
  if (schema.enum?.includes(null)) result.types = [...new Set([...result.types, "null"])].sort();
  if (schema.format && compareFormatPattern) result.format = schema.format;
  if (schema.pattern && compareFormatPattern) result.pattern = schema.pattern;
  if (schema.minimum !== undefined && Math.abs(schema.minimum) !== SAFE_INT) result.minimum = schema.minimum;
  if (schema.maximum !== undefined && Math.abs(schema.maximum) !== SAFE_INT) result.maximum = schema.maximum;
  if (schema.minLength !== undefined) result.minLength = schema.minLength;
  if (schema.maxLength !== undefined) result.maxLength = schema.maxLength;
  if (schema.minItems !== undefined) result.minItems = schema.minItems;
  if (schema.maxItems !== undefined) result.maxItems = schema.maxItems;
  if (schema.properties) {
    result.required = [...(schema.required ?? [])].sort();
    result.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([k, v]) => [k, shape(v, compareFormatPattern)]),
    );
  }
  if (schema.items) result.items = shape(schema.items, compareFormatPattern);
  return result;
}

/** O Zod gera `pattern` para uuid/email/date-time; só comparamos padrões que o OpenAPI declara. */
function alignPatterns(fromZod: Shape, fromOpenApi: Shape): Shape {
  const aligned: Shape = { ...fromZod };
  if (fromOpenApi.pattern === undefined) delete aligned.pattern;
  if (fromZod.properties && fromOpenApi.properties) {
    aligned.properties = Object.fromEntries(
      Object.entries(fromZod.properties).map(([k, v]) => [
        k,
        fromOpenApi.properties?.[k] ? alignPatterns(v, fromOpenApi.properties[k]) : v,
      ]),
    );
  }
  if (fromZod.items && fromOpenApi.items) aligned.items = alignPatterns(fromZod.items, fromOpenApi.items);
  return aligned;
}

export function expectParity(pointer: string, zodSchema: z.ZodType, io: "input" | "output"): void {
  const openApiSchema = resolvePointer(doc, pointer) as JsonSchema | undefined;
  expect(openApiSchema, `ponteiro ${pointer} não existe no OpenAPI`).toBeDefined();
  const expected = shape(openApiSchema!, true);
  const generated = z.toJSONSchema(zodSchema, { io, unrepresentable: "any" }) as JsonSchema;
  expect(alignPatterns(shape(generated, true), expected)).toEqual(expected);
}
