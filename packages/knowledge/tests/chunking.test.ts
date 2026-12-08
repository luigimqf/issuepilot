// Divisão do documento em trechos (feature 006): por título/seção, alvo de ~800 tokens, sobreposição de 100.
import { describe, expect, it } from "vitest";
import {
  CHUNK_MAX_CHARS,
  CHUNK_OVERLAP_CHARS,
  CHUNK_TARGET_CHARS,
  chunkDocument,
} from "../src/index.js";

const paragraph = (label: string, sentences: number) =>
  Array.from({ length: sentences }, (_, i) => `Frase ${i + 1} do parágrafo ${label}.`).join(" ");

describe("chunkDocument", () => {
  it("os tamanhos seguem a estimativa de 4 caracteres por token", () => {
    expect(CHUNK_TARGET_CHARS).toBe(3200);
    expect(CHUNK_OVERLAP_CHARS).toBe(400);
    expect(CHUNK_MAX_CHARS).toBeGreaterThan(CHUNK_TARGET_CHARS);
  });

  it("Markdown é dividido nos títulos e cada trecho leva o título da seção", () => {
    const chunks = chunkDocument({
      mimeType: "text/markdown",
      text: [
        "# Guia de API",
        "",
        "Introdução.",
        "",
        "## Paginação",
        "",
        "Por cursor.",
        "",
        "## Erros",
        "",
        "Formato code e message.",
      ].join("\n"),
    });
    expect(chunks.map((c) => [c.ordinal, c.heading])).toEqual([
      [0, "Guia de API"],
      [1, "Paginação"],
      [2, "Erros"],
    ]);
    expect(chunks[1]!.content).toBe("## Paginação\n\nPor cursor.");
  });

  it("texto antes do primeiro título vira um trecho sem título", () => {
    const chunks = chunkDocument({
      mimeType: "text/markdown",
      text: "Preâmbulo.\n\n# Título\n\nCorpo.",
    });
    expect(chunks.map((c) => [c.heading, c.content])).toEqual([
      [null, "Preâmbulo."],
      ["Título", "# Título\n\nCorpo."],
    ]);
  });

  it("título dentro de bloco de código não divide a seção", () => {
    const chunks = chunkDocument({
      mimeType: "text/markdown",
      text: "# Scripts\n\n```sh\n# comentário de shell\necho oi\n```\n\nFim.",
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.content).toContain("# comentário de shell");
  });

  it("seção só com o título (sem corpo) não gera trecho", () => {
    const chunks = chunkDocument({
      mimeType: "text/markdown",
      text: "# Vazia\n\n# Cheia\n\nCorpo.",
    });
    expect(chunks.map((c) => c.heading)).toEqual(["Cheia"]);
  });

  it("seção longa vira vários trechos perto do alvo, com sobreposição e o título em cada um", () => {
    const body = Array.from({ length: 30 }, (_, i) => paragraph(String(i + 1), 12)).join("\n\n");
    const chunks = chunkDocument({ mimeType: "text/markdown", text: `## Retenção\n\n${body}` });
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.heading).toBe("Retenção");
      expect(chunk.content.startsWith("## Retenção\n\n")).toBe(true);
      expect(chunk.content.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    }
    // Todos menos o último ficam perto do alvo.
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.content.length).toBeGreaterThan(CHUNK_TARGET_CHARS / 2);
    }
    // Sobreposição: o fim de um trecho reaparece no começo do seguinte.
    const tail = chunks[0]!.content.slice(-120);
    expect(chunks[1]!.content).toContain(tail);
    expect(chunks.map((c) => c.ordinal)).toEqual(chunks.map((_, i) => i));
    // Nada se perde: toda frase do corpo está em algum trecho.
    expect(chunks.some((c) => c.content.includes("Frase 12 do parágrafo 30."))).toBe(true);
  });

  it("parágrafo único maior que o teto é cortado sem passar do teto", () => {
    const chunks = chunkDocument({
      mimeType: "text/markdown",
      text: "palavra ".repeat(2500).trim(),
    });
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    const unbroken = chunkDocument({ mimeType: "text/markdown", text: "x".repeat(10_000) });
    for (const chunk of unbroken) expect(chunk.content.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    expect(unbroken.map((c) => c.content).join("").length).toBeGreaterThanOrEqual(10_000);
  });

  it("documento curto vira um trecho; texto vazio não gera trecho", () => {
    expect(chunkDocument({ mimeType: "text/markdown", text: "Só uma linha." })).toEqual([
      { ordinal: 0, heading: null, content: "Só uma linha." },
    ]);
    expect(chunkDocument({ mimeType: "text/markdown", text: "  \n\n " })).toEqual([]);
  });

  it("PDF: sem títulos; '#' no texto não vira seção e páginas curtas ficam no mesmo trecho", () => {
    const chunks = chunkDocument({
      mimeType: "application/pdf",
      text: "# não é título\nlinha 2",
      pages: ["# não é título\nlinha 2", "página 2"],
    });
    expect(chunks).toEqual([
      { ordinal: 0, heading: null, content: "# não é título\nlinha 2\n\npágina 2" },
    ]);
  });

  it("PDF longo é dividido por página e por linha", () => {
    const page = (n: number) =>
      Array.from(
        { length: 40 },
        (_, i) => `Página ${n}, linha ${i + 1}: ${"texto ".repeat(12)}`,
      ).join("\n");
    const pages = [page(1), page(2), page(3)];
    const chunks = chunkDocument({ mimeType: "application/pdf", text: pages.join("\n\n"), pages });
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.heading).toBeNull();
      expect(chunk.content.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    }
    expect(chunks.some((c) => c.content.includes("Página 3, linha 40"))).toBe(true);
  });
});
