// Hash do conteúdo de uma versão de spec (ADR-0003): o servidor o grava em `spec_versions.content_sha256` e o
// MCP server o recalcula sobre os arquivos locais para detectar divergência. Fica fora do índice do pacote
// porque usa `node:crypto` (o índice também é carregado pelo console): importe de
// `@issue-pilot/contracts/spec-hash`.
import { createHash } from "node:crypto";

/** JSON com as chaves ordenadas em todos os níveis e sem espaços: reformatar o arquivo não muda o hash. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * SHA-256 do `spec.md` com as quebras de linha normalizadas (o Git no Windows pode gravar CRLF), um byte
 * nulo de separação e o `plan.json` canônico.
 */
export function specContentSha256(contentMd: string, planJson: unknown): string {
  return createHash("sha256")
    .update(contentMd.replace(/\r\n/g, "\n"), "utf8")
    .update("\0")
    .update(canonicalJson(planJson), "utf8")
    .digest("hex");
}
