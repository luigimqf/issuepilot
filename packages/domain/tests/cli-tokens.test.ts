import { describe, expect, it } from "vitest";
import {
  AGENT_NAMES,
  CLI_TOKEN_RENEW_INTERVAL_MS,
  cliTokenState,
  formatUserCode,
  isAgentName,
  nextCliTokenExpiry,
  normalizeUserCode,
  parseRemoteUrl,
  shouldRenewCliToken,
  USER_CODE_ALPHABET,
} from "../src/index.js";

const NOW = new Date("2026-12-08T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe("estado do token de CLI", () => {
  it("ativo enquanto não revogado e não vencido", () => {
    expect(cliTokenState({ expiresAt: at(DAY), revokedAt: null }, NOW)).toBe("active");
  });

  it("vencido a partir do instante de expiração", () => {
    expect(cliTokenState({ expiresAt: NOW, revokedAt: null }, NOW)).toBe("expired");
    expect(cliTokenState({ expiresAt: at(-1), revokedAt: null }, NOW)).toBe("expired");
  });

  it("revogado vence sobre vencido", () => {
    expect(cliTokenState({ expiresAt: at(-DAY), revokedAt: at(-2 * DAY) }, NOW)).toBe("revoked");
    expect(cliTokenState({ expiresAt: at(DAY), revokedAt: at(-1) }, NOW)).toBe("revoked");
  });
});

describe("renovação do token de CLI", () => {
  it("nova validade: agora + dias", () => {
    expect(nextCliTokenExpiry(NOW, 90).toISOString()).toBe("2027-03-08T12:00:00.000Z");
  });

  it("renova no primeiro uso e depois no máximo uma vez por hora", () => {
    expect(shouldRenewCliToken(null, NOW)).toBe(true);
    expect(shouldRenewCliToken(at(-CLI_TOKEN_RENEW_INTERVAL_MS + 1), NOW)).toBe(false);
    expect(shouldRenewCliToken(at(-CLI_TOKEN_RENEW_INTERVAL_MS), NOW)).toBe(true);
    expect(CLI_TOKEN_RENEW_INTERVAL_MS).toBe(60 * 60 * 1000);
  });
});

describe("código do usuário (device flow)", () => {
  it("alfabeto sem caracteres ambíguos, dentro de A-Z0-9", () => {
    expect(USER_CODE_ALPHABET).toMatch(/^[A-Z0-9]+$/);
    for (const char of "01OIL") expect(USER_CODE_ALPHABET).not.toContain(char);
    expect(new Set(USER_CODE_ALPHABET).size).toBe(USER_CODE_ALPHABET.length);
  });

  it("oito bytes aleatórios viram XXXX-XXXX no padrão do contrato", () => {
    const code = formatUserCode(Uint8Array.from([0, 1, 2, 3, 250, 251, 252, 253]));
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    for (const char of code.replace("-", "")) expect(USER_CODE_ALPHABET).toContain(char);
    expect(formatUserCode(Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0]))).toBe(
      `${USER_CODE_ALPHABET[0]!.repeat(4)}-${USER_CODE_ALPHABET[0]!.repeat(4)}`,
    );
  });

  it("recusa quantidade errada de bytes", () => {
    expect(() => formatUserCode(Uint8Array.from([1, 2, 3]))).toThrow();
  });

  it("normaliza o que a pessoa digita", () => {
    expect(normalizeUserCode(" abcd-2345 ")).toBe("ABCD-2345");
    expect(normalizeUserCode("abcd2345")).toBe("ABCD-2345");
    expect(normalizeUserCode("ABCD 2345")).toBe("ABCD-2345");
    expect(normalizeUserCode("ABC-2345")).toBeNull();
    expect(normalizeUserCode("ABCD-23456")).toBeNull();
    expect(normalizeUserCode("ABCD-23$5")).toBeNull();
  });
});

describe("remote do Git → repositório", () => {
  const payments = { host: "github.com", fullName: "acme/payments" };

  it.each([
    "git@github.com:acme/payments.git",
    "git@github.com:acme/payments",
    "https://github.com/acme/payments.git",
    "https://github.com/acme/payments",
    "https://github.com/acme/payments/",
    "http://github.com/acme/payments.git",
    "ssh://git@github.com/acme/payments.git",
    "ssh://git@github.com:22/acme/payments.git",
    "https://ana@github.com/acme/payments.git",
    "git://github.com/acme/payments.git",
    "  https://GitHub.com/acme/payments.git  ",
  ])("%s", (remote) => {
    expect(parseRemoteUrl(remote)).toEqual(payments);
  });

  it("mantém a grafia do nome e põe o host em minúsculas", () => {
    expect(parseRemoteUrl("git@GITHUB.com:Acme/Payments.git")).toEqual({
      host: "github.com",
      fullName: "Acme/Payments",
    });
  });

  it("nunca devolve a credencial embutida na URL", () => {
    const parsed = parseRemoteUrl("https://ana:ghp_segredo@github.com/acme/payments.git");
    expect(parsed).toEqual(payments);
    expect(JSON.stringify(parsed)).not.toContain("ghp_segredo");
  });

  it.each([
    "",
    "   ",
    "acme/payments",
    "https://github.com/acme",
    "https://github.com/",
    "https://github.com/acme/payments/tree/main",
    "git@github.com:payments.git",
    "/home/ana/repos/payments",
    "file:///home/ana/repos/payments.git",
    "https://github.com/acme/pay ments",
    "https://github.com/acme/..",
  ])("recusa %j", (remote) => {
    expect(parseRemoteUrl(remote)).toBeNull();
  });
});

describe("agentes do plugin", () => {
  it("os oito do glossário", () => {
    expect([...AGENT_NAMES]).toEqual([
      "spec-writer",
      "rule-guardian",
      "implementer",
      "test-runner",
      "code-reviewer",
      "security-auditor",
      "acceptance-verifier",
      "pr-writer",
    ]);
  });

  it("reconhece só os nomes do catálogo", () => {
    expect(isAgentName("spec-writer")).toBe(true);
    expect(isAgentName("Spec-Writer")).toBe(false);
    expect(isAgentName("root")).toBe(false);
  });
});
