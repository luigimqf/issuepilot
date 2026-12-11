// Hash da spec (ADR-0003): o mesmo no servidor e no MCP server, estável a CRLF e à forma do JSON.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson, specContentSha256 } from "../src/spec-hash.js";

const md = "# Spec\n\n## Contexto\n- AC-1: algo\n";
const plan = { issueKey: "PAG-42", specVersion: 1, tasks: [{ code: "T-1", covers: ["AC-1"] }] };

describe("specContentSha256", () => {
  it("é um SHA-256 em hexadecimal, estável", () => {
    const hash = specContentSha256(md, plan);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(specContentSha256(md, plan)).toBe(hash);
  });

  it("CRLF e LF dão o mesmo hash", () => {
    expect(specContentSha256(md.replaceAll("\n", "\r\n"), plan)).toBe(specContentSha256(md, plan));
  });

  it("a ordem das chaves e a indentação do JSON não mudam o hash", () => {
    const reordered = JSON.parse(
      JSON.stringify({ tasks: [{ covers: ["AC-1"], code: "T-1" }], specVersion: 1, issueKey: "PAG-42" }, null, 4),
    ) as Record<string, unknown>;
    expect(specContentSha256(md, reordered)).toBe(specContentSha256(md, plan));
  });

  it("mudar o texto, o plano ou a ordem de uma lista muda o hash", () => {
    const hash = specContentSha256(md, plan);
    expect(specContentSha256(`${md}x`, plan)).not.toBe(hash);
    expect(specContentSha256(md, { ...plan, specVersion: 2 })).not.toBe(hash);
    expect(
      specContentSha256(md, { ...plan, tasks: [{ code: "T-1", covers: ["AC-1", "AC-2"] }] }),
    ).not.toBe(hash);
  });

  it("o texto e o plano não se confundem na fronteira", () => {
    expect(specContentSha256("a\n{}", {})).not.toBe(specContentSha256("a", {}));
  });

  it("JSON canônico: chaves ordenadas em todos os níveis, sem espaços", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: null }], c: "x" } })).toBe(
      '{"a":{"c":"x","d":[2,{"y":null,"z":1}]},"b":1}',
    );
  });

  it("o índice do pacote não importa node:crypto (o console também o usa)", () => {
    const index = readFileSync(resolve(import.meta.dirname, "../src/index.ts"), "utf8");
    expect(index).not.toContain("spec-hash");
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8")) as {
      exports: Record<string, unknown>;
    };
    expect(pkg.exports["./spec-hash"]).toBeDefined();
  });
});
