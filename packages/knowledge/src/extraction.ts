// Extração de texto dos documentos (feature 006): PDF pela biblioteca `unpdf` (PDF.js, sem binário nativo) e
// Markdown direto. Sem OCR no MVP: PDF sem texto é falha definitiva.
import { extractText as extractPdfText, getDocumentProxy } from "unpdf";
import type { KnowledgeMimeType } from "./file-kind.js";

export interface ExtractedDocument {
  /** Texto inteiro (as páginas separadas por linha em branco). */
  text: string;
  /** Texto de cada página do PDF; no Markdown, o texto inteiro numa página só. */
  pages: string[];
}

/** O arquivo não tem texto extraível (PDF escaneado, Markdown vazio). Falha definitiva. */
export class NoTextError extends Error {
  constructor() {
    super("O documento não tem texto extraível.");
    this.name = "NoTextError";
  }
}

/** O arquivo não pôde ser lido (corrompido, protegido por senha). Falha definitiva. */
export class UnreadableFileError extends Error {
  constructor() {
    // Mensagem fixa: o erro da biblioteca pode citar trechos do arquivo.
    super("O arquivo não pôde ser lido.");
    this.name = "UnreadableFileError";
  }
}

/** Marca de ordem de bytes (BOM) que editores gravam no começo de arquivos UTF-8. */
const BOM = String.fromCharCode(0xfeff);

/**
 * Caracteres de controle que o Postgres não grava em `text` (o NUL) ou que só sujam o trecho: o PDF.js devolve
 * `U+0000` para glifos sem mapeamento em algumas fontes. Tabulação e quebra de linha ficam.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const normalize = (text: string) =>
  (text.startsWith(BOM) ? text.slice(1) : text)
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARACTERS, "")
    .trim();

export async function extractText(
  bytes: Uint8Array,
  mimeType: KnowledgeMimeType,
): Promise<ExtractedDocument> {
  let pages: string[];
  if (mimeType === "text/markdown") {
    pages = [normalize(new TextDecoder("utf-8").decode(bytes))];
  } else {
    try {
      // Cópia: o PDF.js toma posse do buffer que recebe.
      const pdf = await getDocumentProxy(new Uint8Array(bytes));
      const extracted = await extractPdfText(pdf, { mergePages: false });
      pages = extracted.text.map(normalize);
    } catch {
      throw new UnreadableFileError();
    }
  }
  pages = pages.filter((page) => page !== "");
  if (pages.length === 0) throw new NoTextError();
  return { text: pages.join("\n\n"), pages };
}
