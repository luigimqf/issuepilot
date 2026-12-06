import { ISSUE_TEMPLATE_LIMITS } from "@issue-pilot/contracts";

/**
 * Chave sugerida a partir do rótulo do campo: minúsculas, sem acentos, com `_` no lugar do resto
 * (ex. "Passos para reproduzir" → `passos_para_reproduzir`). Sempre no formato que a API aceita
 * (`^[a-z][a-z0-9_]*$`, até 60 caracteres); rótulo sem letras nem números devolve vazio.
 */
export function suggestFieldKey(label: string): string {
  const slug = label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!slug) return "";
  const key = /^[a-z]/.test(slug) ? slug : `campo_${slug}`;
  return key.slice(0, ISSUE_TEMPLATE_LIMITS.key).replace(/_+$/, "");
}
