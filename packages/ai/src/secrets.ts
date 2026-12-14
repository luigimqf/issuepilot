// A varredura de segredos vive no domínio (pura, sem I/O), para a API também usá-la no contexto servido ao
// plugin (feature 011). Reexportada aqui para quem já a importava de `@issue-pilot/ai`.
export { redactSecrets, SECRET_PLACEHOLDER, type RedactionResult } from "@issue-pilot/domain";
