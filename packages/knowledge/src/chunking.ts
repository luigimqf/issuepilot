// Divisão do documento em trechos (spec 006: por seção/título, ~800 tokens, sobreposição de 100).
// O tamanho é estimado por caracteres (4 por token), sem tokenizador. Markdown é dividido pelos títulos; PDF
// não traz títulos de forma confiável e é dividido por página e por linha.
import type { KnowledgeMimeType } from "./file-kind.js";

/** Estimativa de caracteres por token. */
export const CHARS_PER_TOKEN = 4;
/** Alvo de ~800 tokens por trecho. */
export const CHUNK_TARGET_CHARS = 800 * CHARS_PER_TOKEN;
/** Sobreposição de ~100 tokens entre trechos da mesma seção. */
export const CHUNK_OVERLAP_CHARS = 100 * CHARS_PER_TOKEN;
/** Teto de um trecho, contando o título e a sobreposição. */
export const CHUNK_MAX_CHARS = 1000 * CHARS_PER_TOKEN;

export interface DocumentChunk {
  ordinal: number;
  /** Título da seção de onde o trecho veio (Markdown); nulo sem título e em PDF. */
  heading: string | null;
  content: string;
}

interface Section {
  /** Linha do título como está no documento ("## Paginação"), ou nulo. */
  headingLine: string | null;
  heading: string | null;
  body: string;
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** Seções do Markdown: cada título abre uma; o que vem antes do primeiro fica numa seção sem título. */
function markdownSections(text: string): Section[] {
  const sections: Section[] = [];
  let current: Section = { headingLine: null, heading: null, body: "" };
  let fence: string | null = null;
  const lines: string[] = [];
  const close = () => {
    current.body = lines.join("\n").trim();
    sections.push(current);
    lines.length = 0;
  };
  for (const line of text.split("\n")) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1]!;
      else if (fenceMatch[1] === fence) fence = null;
    }
    const heading = fence === null && !fenceMatch ? HEADING.exec(line) : null;
    if (heading) {
      close();
      current = { headingLine: line.trim(), heading: heading[2]!.trim(), body: "" };
    } else {
      lines.push(line);
    }
  }
  close();
  return sections.filter((section) => section.body !== "");
}

/** Corta um texto sem quebras úteis em pedaços de até `size`, de preferência num espaço. */
function hardSplit(text: string, size: number): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const space = rest.lastIndexOf(" ", size);
    const cut = space > size / 2 ? space : size;
    pieces.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest !== "") pieces.push(rest);
  return pieces;
}

/** Unidades que não devem ser partidas: parágrafos; os grandes demais, em linhas; as linhas grandes, à força. */
function units(body: string, size: number): Array<{ text: string; separator: string }> {
  const result: Array<{ text: string; separator: string }> = [];
  for (const paragraph of body.split(/\n\s*\n/)) {
    const trimmed = paragraph.trim();
    if (trimmed === "") continue;
    if (trimmed.length <= size) {
      result.push({ text: trimmed, separator: "\n\n" });
      continue;
    }
    const lines = trimmed.split("\n");
    lines.forEach((line, index) => {
      const separator = index === 0 ? "\n\n" : "\n";
      const pieces = line.length <= size ? [line] : hardSplit(line, size);
      pieces.forEach((piece, pieceIndex) =>
        result.push({ text: piece, separator: pieceIndex === 0 ? separator : "\n" }),
      );
    });
  }
  return result;
}

/** Fim do trecho anterior que reaparece no começo do seguinte, a partir de um limite de palavra. */
function overlapTail(content: string): string {
  if (content.length <= CHUNK_OVERLAP_CHARS) return content;
  const tail = content.slice(-CHUNK_OVERLAP_CHARS);
  const space = tail.search(/\s/);
  return space >= 0 && space < tail.length - 1 ? tail.slice(space + 1) : tail;
}

/** Divide o corpo de uma seção em pedaços perto do alvo, com sobreposição entre eles. */
function splitBody(body: string, budget: number): string[] {
  if (body.length <= budget) return [body];
  const target = Math.min(CHUNK_TARGET_CHARS, budget);
  const unitSize = budget - CHUNK_OVERLAP_CHARS - 2;
  const pieces: string[] = [];
  let current = "";
  let fresh = true;
  for (const unit of units(body, unitSize)) {
    const joined = current === "" ? unit.text : `${current}${unit.separator}${unit.text}`;
    if (current !== "" && !fresh && joined.length > target) {
      pieces.push(current);
      current = `${overlapTail(current)}\n\n${unit.text}`;
    } else {
      current = joined;
    }
    fresh = false;
  }
  if (current !== "") pieces.push(current);
  return pieces;
}

export function chunkDocument(input: {
  mimeType: KnowledgeMimeType;
  text: string;
  /** Páginas do PDF (de `extractText`); sem elas, o texto inteiro. */
  pages?: readonly string[];
}): DocumentChunk[] {
  const sections: Section[] =
    input.mimeType === "text/markdown"
      ? markdownSections(input.text)
      : [
          {
            headingLine: null,
            heading: null,
            body: (input.pages ?? [input.text])
              .map((page) => page.trim())
              .filter((page) => page !== "")
              .join("\n\n"),
          },
        ].filter((section) => section.body !== "");

  const chunks: DocumentChunk[] = [];
  for (const section of sections) {
    const prefix = section.headingLine ? `${section.headingLine.slice(0, 200)}\n\n` : "";
    for (const piece of splitBody(section.body, CHUNK_MAX_CHARS - prefix.length)) {
      chunks.push({
        ordinal: chunks.length,
        heading: section.heading ? section.heading.slice(0, 200) : null,
        content: `${prefix}${piece}`,
      });
    }
  }
  return chunks;
}
