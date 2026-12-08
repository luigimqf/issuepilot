// Regras do token de CLI e do device flow (feature 007; contracts/modelo-de-dados.md › CliToken).
// Sem I/O: quem chama passa o instante atual e os bytes aleatórios.

export type CliTokenState = "active" | "revoked" | "expired";

/** A renovação (`last_used_at`, `expires_at`) é gravada no máximo uma vez por hora por token. */
export const CLI_TOKEN_RENEW_INTERVAL_MS = 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Revogado vence sobre vencido: é o motivo que o dev precisa ver. */
export function cliTokenState(
  token: { expiresAt: Date; revokedAt: Date | null },
  now: Date,
): CliTokenState {
  if (token.revokedAt) return "revoked";
  return token.expiresAt.getTime() <= now.getTime() ? "expired" : "active";
}

export function nextCliTokenExpiry(now: Date, ttlDays: number): Date {
  return new Date(now.getTime() + ttlDays * DAY_MS);
}

export function shouldRenewCliToken(lastUsedAt: Date | null, now: Date): boolean {
  return !lastUsedAt || now.getTime() - lastUsedAt.getTime() >= CLI_TOKEN_RENEW_INTERVAL_MS;
}

/** Letras e dígitos do código exibido no terminal, sem os que se confundem (0/O, 1/I/L). */
export const USER_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const USER_CODE_LENGTH = 8;

/** Oito bytes aleatórios → `XXXX-XXXX` (padrão `^[A-Z0-9]{4}-[A-Z0-9]{4}$` do contrato). */
export function formatUserCode(randomBytes: Uint8Array): string {
  if (randomBytes.length !== USER_CODE_LENGTH) {
    throw new Error(`O código do usuário precisa de ${USER_CODE_LENGTH} bytes aleatórios.`);
  }
  const chars = Array.from(
    randomBytes,
    (byte) => USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length]!,
  );
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

/** O que a pessoa digitou na tela de ativação → `XXXX-XXXX`, ou nulo se não tem a forma de um código. */
export function normalizeUserCode(input: string): string | null {
  const compact = input.toUpperCase().replace(/[\s-]/g, "");
  if (!/^[A-Z0-9]{8}$/.test(compact)) return null;
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

/** Subagentes do plugin (specs/glossario.md › Agente): valores aceitos em `X-Issue-Pilot-Agent`. */
export const AGENT_NAMES = [
  "spec-writer",
  "rule-guardian",
  "implementer",
  "test-runner",
  "code-reviewer",
  "security-auditor",
  "acceptance-verifier",
  "pr-writer",
] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export function isAgentName(value: string): value is AgentName {
  return (AGENT_NAMES as readonly string[]).includes(value);
}

export type CliTokenEventType = "cli_token.issued" | "cli_token.revoked";

/** Quem revogou: o próprio usuário, alguém com `users.manage`, ou a desativação do usuário. */
export type CliTokenRevokeReason = "self" | "admin" | "user_deactivated";
