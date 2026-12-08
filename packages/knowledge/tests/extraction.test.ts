// Tipo de arquivo e extração de texto (feature 006), com os arquivos de exemplo de tests/fixtures/knowledge.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertFileSize,
  detectFileKind,
  extractText,
  FileTooLargeError,
  KNOWLEDGE_MAX_FILE_BYTES,
  NoTextError,
  UnreadableFileError,
} from "../src/index.js";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(resolve(import.meta.dirname, "../../../tests/fixtures/knowledge", name)),
  );
const text = (value: string) => new TextEncoder().encode(value);

describe("detectFileKind", () => {
  it("PDF: extensão .pdf e assinatura %PDF-", () => {
    expect(detectFileKind("politica-lgpd.pdf", fixture("politica-lgpd.pdf"))).toBe(
      "application/pdf",
    );
    expect(detectFileKind("POLITICA.PDF", fixture("politica-lgpd.pdf"))).toBe("application/pdf");
  });

  it("Markdown: .md ou .markdown em UTF-8", () => {
    expect(detectFileKind("guia-api.md", fixture("guia-api.md"))).toBe("text/markdown");
    expect(detectFileKind("Guia.MARKDOWN", text("# Título\n\nAção"))).toBe("text/markdown");
  });

  it("recusa outras extensões, mesmo com conteúdo de PDF", () => {
    expect(detectFileKind("planilha.xlsx", fixture("planilha.xlsx"))).toBeNull();
    expect(detectFileKind("politica.txt", text("texto"))).toBeNull();
    expect(detectFileKind("politica.pdf.exe", fixture("politica-lgpd.pdf"))).toBeNull();
    expect(detectFileKind("sem-extensao", text("# Título"))).toBeNull();
  });

  it("recusa .pdf sem a assinatura e .md que não é texto", () => {
    expect(detectFileKind("falso.pdf", text("# isto é markdown"))).toBeNull();
    expect(detectFileKind("falso.pdf", new Uint8Array())).toBeNull();
    expect(
      detectFileKind("binario.md", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00])),
    ).toBeNull();
    expect(detectFileKind("latin1.md", new Uint8Array([0x61, 0xe7, 0xe3, 0x6f]))).toBeNull();
  });
});

describe("assertFileSize", () => {
  it("aceita até 20 MB e recusa acima", () => {
    expect(() => assertFileSize(KNOWLEDGE_MAX_FILE_BYTES)).not.toThrow();
    expect(() => assertFileSize(KNOWLEDGE_MAX_FILE_BYTES + 1)).toThrow(FileTooLargeError);
    expect(KNOWLEDGE_MAX_FILE_BYTES).toBe(20_971_520);
  });
});

describe("extractText", () => {
  it("PDF com texto: devolve o texto de cada página, com acentos", async () => {
    const extracted = await extractText(fixture("politica-lgpd.pdf"), "application/pdf");
    expect(extracted.pages).toHaveLength(1);
    expect(extracted.text).toContain("Política de Proteção de Dados Pessoais (LGPD)");
    expect(extracted.text).toContain("Nenhum sistema pode logar CPF");
  });

  it("PDF sem texto: NoTextError", async () => {
    await expect(extractText(fixture("sem-texto.pdf"), "application/pdf")).rejects.toBeInstanceOf(
      NoTextError,
    );
  });

  it("PDF corrompido: erro definitivo, sem o conteúdo na mensagem", async () => {
    const error = await extractText(text("%PDF-1.4 conteúdo-secreto"), "application/pdf").catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(UnreadableFileError);
    expect(error.message).not.toContain("conteúdo-secreto");
  });

  it("Markdown: devolve o texto com os títulos, sem BOM e com quebras de linha normalizadas", async () => {
    const extracted = await extractText(
      text(`${String.fromCharCode(0xfeff)}# Guia\r\n\r\nTexto com ação.\r\n`),
      "text/markdown",
    );
    expect(extracted.text).toBe("# Guia\n\nTexto com ação.");
    expect(extracted.pages).toEqual(["# Guia\n\nTexto com ação."]);
    const guide = await extractText(fixture("guia-api.md"), "text/markdown");
    expect(guide.text).toContain("## Paginação");
  });

  it("Markdown vazio ou só com espaços: NoTextError", async () => {
    await expect(extractText(text("  \n\n "), "text/markdown")).rejects.toBeInstanceOf(NoTextError);
  });
});
