// Leitura e validação estrutural de contracts/openapi.yaml.
// Usado pelo teste de contrato (tests/openapi.test.ts), pelo teste de paridade com o Zod
// e pelo comando `pnpm contract:check`.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

export const OPENAPI_PATH = resolve(import.meta.dirname, "../../../contracts/openapi.yaml");

export type OpenApiDoc = {
  openapi: string;
  paths: Record<string, Record<string, OpenApiOperation | unknown>>;
  components: {
    securitySchemes: Record<string, unknown>;
    schemas: Record<string, JsonSchema>;
    responses: Record<string, unknown>;
    parameters: Record<string, unknown>;
  };
  security?: Array<Record<string, string[]>>;
};

export type OpenApiOperation = {
  operationId?: string;
  security?: Array<Record<string, string[]>>;
  responses: Record<string, unknown>;
  "x-feature"?: string;
};

export type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  $ref?: string;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  allOf?: JsonSchema[];
  format?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  description?: string;
};

export const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;

const loaded = new Map<string, OpenApiDoc>();

/**
 * O contrato, lido uma vez por arquivo em cada processo: interpretar as quase 4 mil linhas a cada chamada fazia um
 * teste com seis leituras passar dos 5 s no CI. Quem lê não altera o documento.
 */
export function loadOpenApi(path = OPENAPI_PATH): OpenApiDoc {
  const cached = loaded.get(path);
  if (cached) return cached;
  const doc = parse(readFileSync(path, "utf8")) as OpenApiDoc;
  loaded.set(path, doc);
  return doc;
}

/** Resolve um ponteiro local (`#/components/...`); `undefined` se não existir. */
export function resolvePointer(doc: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = doc;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (node === null || typeof node !== "object" || !(key in node)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** Lista todas as `$ref` do documento que não resolvem. */
export function findUnresolvedRefs(doc: unknown): string[] {
  const missing: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node === null || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") {
        if (resolvePointer(doc, value) === undefined) missing.push(value);
      } else {
        visit(value);
      }
    }
  };
  visit(doc);
  return missing;
}

/** Operações do documento como `[path, method, operation]`. */
export function operations(doc: OpenApiDoc): Array<[string, string, OpenApiOperation]> {
  const result: Array<[string, string, OpenApiOperation]> = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (op) result.push([path, method, op as OpenApiOperation]);
    }
  }
  return result;
}

/** Erros estruturais do contrato (vazio = válido). */
export function validateOpenApi(doc: OpenApiDoc): string[] {
  const errors: string[] = [];
  if (!/^3\.1\./.test(String(doc.openapi))) errors.push("openapi deve ser 3.1.x");
  for (const ref of findUnresolvedRefs(doc)) errors.push(`$ref não resolve: ${ref}`);

  const operationIds = new Set<string>();
  const schemes = Object.keys(doc.components?.securitySchemes ?? {});
  for (const [path, method, op] of operations(doc)) {
    const where = `${method.toUpperCase()} ${path}`;
    if (!op.operationId) errors.push(`${where} sem operationId`);
    else if (operationIds.has(op.operationId)) errors.push(`operationId repetido: ${op.operationId}`);
    else operationIds.add(op.operationId);
    if (!op.responses || Object.keys(op.responses).length === 0) {
      errors.push(`${where} sem respostas`);
    }
    for (const requirement of op.security ?? []) {
      for (const scheme of Object.keys(requirement)) {
        if (!schemes.includes(scheme)) errors.push(`${where} usa security scheme inexistente ${scheme}`);
      }
    }
  }
  return errors;
}
