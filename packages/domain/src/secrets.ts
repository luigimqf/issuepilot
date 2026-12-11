// Varredura de segredos antes de enviar qualquer contexto ao modelo ou ao plugin (specs/constitution.md §5;
// ADR-0007). Pura, sem I/O: o worker a usa antes das chamadas de IA (`packages/ai` a reexporta) e a API, no
// contexto servido ao plugin (feature 011). Cada segredo sai trocado por um marcador; nada é logado.

export const SECRET_PLACEHOLDER = "[segredo removido]";

export interface RedactionResult {
  text: string;
  /** Quantos segredos foram trocados (para log e métricas; nunca o valor). */
  redactions: number;
}

/** Padrões em que o trecho inteiro é o segredo. */
const WHOLE_MATCH: readonly RegExp[] = [
  // Chaves privadas em PEM (bloco inteiro).
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  // Chaves da Anthropic e de outros provedores com o prefixo sk-.
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/g,
  // Chaves de acesso da AWS.
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  // Tokens do GitHub.
  /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g,
  // Tokens do Slack.
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  // JWT (três partes em base64url).
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

/** Senha embutida em URL de conexão: `esquema://usuario:senha@host`. Troca só a senha. */
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]{3,})(@)/gi;

/**
 * `chave = valor` com nome de credencial. Troca só o valor, e só quando ele tem cara de segredo (ao menos 8
 * caracteres e algum dígito ou símbolo): "o token: expira em 1 hora" fica como está.
 */
const ASSIGNMENT =
  /(\b(?:password|passwd|senha|secret|segredo|token|api[_-]?key|access[_-]?key|client[_-]?secret)\b\s*[:=]\s*["']?)(?!\[)(?=[^\s"']*[\d!@#$%^&*+/=_-])([^\s"']{8,})/gi;

/** Troca segredos reconhecíveis por `SECRET_PLACEHOLDER`. Texto comum fica intacto. */
export function redactSecrets(input: string): RedactionResult {
  let redactions = 0;
  let text = input;
  for (const pattern of WHOLE_MATCH) {
    text = text.replace(pattern, () => {
      redactions += 1;
      return SECRET_PLACEHOLDER;
    });
  }
  text = text.replace(URL_PASSWORD, (_match, before: string, _secret: string, after: string) => {
    redactions += 1;
    return `${before}${SECRET_PLACEHOLDER}${after}`;
  });
  text = text.replace(ASSIGNMENT, (_match, before: string) => {
    redactions += 1;
    return `${before}${SECRET_PLACEHOLDER}`;
  });
  return { text, redactions };
}
