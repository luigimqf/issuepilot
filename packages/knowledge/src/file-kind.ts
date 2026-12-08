// Tipo e tamanho do arquivo enviado à base de conhecimento (spec 006). O formato é decidido pela extensão e
// pelo conteúdo; o tipo informado pelo navegador é ignorado.

/** Limite de 20 MB por arquivo (spec 006 › Decisões registradas). */
export const KNOWLEDGE_MAX_FILE_BYTES = 20 * 1024 * 1024;

export type KnowledgeMimeType = "application/pdf" | "text/markdown";

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

function isUtf8Text(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * `application/pdf` para `.pdf` com a assinatura `%PDF-`; `text/markdown` para `.md` ou `.markdown` em texto
 * UTF-8; nulo para o resto (a API responde 415).
 */
export function detectFileKind(fileName: string, bytes: Uint8Array): KnowledgeMimeType | null {
  const extension = /\.([^.\\/]+)$/.exec(fileName.trim())?.[1]?.toLowerCase();
  if (extension === "pdf") {
    return PDF_SIGNATURE.every((byte, index) => bytes[index] === byte) ? "application/pdf" : null;
  }
  if (extension === "md" || extension === "markdown") {
    return isUtf8Text(bytes) ? "text/markdown" : null;
  }
  return null;
}

/** Arquivo acima do limite (a API responde 413). */
export class FileTooLargeError extends Error {
  constructor() {
    super("Arquivo acima do limite de 20 MB.");
    this.name = "FileTooLargeError";
  }
}

export function assertFileSize(sizeBytes: number): void {
  if (sizeBytes > KNOWLEDGE_MAX_FILE_BYTES) throw new FileTooLargeError();
}
