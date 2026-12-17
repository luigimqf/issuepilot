// Detector de segredos do plugin (feature 013, P10). Os valores são montados na hora: nenhum segredo, nem de
// mentira, fica escrito no repositório.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AddedLine } from "../src/git-workspace.js";
import { findSecrets } from "../src/security/secrets.js";

const COMMIT = "a".repeat(40);
const lines = (file: string, ...texts: string[]): AddedLine[] =>
  texts.map((text, index) => ({ commit: COMMIT, file, line: index + 1, text }));
const scan = (text: string, file = "src/config.ts") => findSecrets(lines(file, text));
const severities = (text: string, file?: string) => scan(text, file).map((item) => item.severity);

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const upper = (length: number) => hex(length).toUpperCase().slice(0, length);
const base64 = (bytes: number) => randomBytes(bytes).toString("base64").replace(/[+/=]/g, "x");
const join = (...parts: string[]) => parts.join("");

/** Formato reconhecível → um valor de exemplo. */
const CERTAIN: Array<[string, string]> = [
  ["AWS", join("AK", "IA", upper(16))],
  ["AWS", join("AS", "IA", upper(16))],
  ["GitHub", join("gh", "p_", hex(18))],
  ["GitHub", join("github", "_pat_", hex(20))],
  ["GitLab", join("gl", "pat-", hex(12))],
  ["Slack", join("xo", "xb-", "1234567890-", hex(12))],
  ["Google", join("AI", "za", hex(20).slice(0, 35))],
  ["Stripe", join("sk", "_live_", hex(12))],
  ["npm", join("np", "m_", hex(18))],
  ["Anthropic", join("sk-", "ant-", "api03-", hex(20))],
  ["OpenAI", join("sk-", "proj-", hex(20))],
];

describe("findSecrets", () => {
  it.each(CERTAIN)("%s: crítico, com arquivo e linha, sem o valor", (kind, value) => {
    const found = findSecrets(lines("src/config.ts", "// nada", `const k = "${value}";`));
    expect(found).toEqual([
      {
        severity: "critical",
        file: "src/config.ts",
        line: 2,
        message: `Segredo no commit aaaaaaa (${kind}).`,
      },
    ]);
    expect(JSON.stringify(found)).not.toContain(value);
  });

  it("formato incompleto, de exemplo ou dentro de outra palavra não acusa", () => {
    for (const text of [
      join("AK", "IA", "IOSFODNN7", "EXAMPLE"),
      join("gh", "p_", "x".repeat(36)),
      join("gh", "p_", "curto"),
      "sk-loading-animation-container-wrapper",
      join("sk", "_live_"),
      "const npm_config_registry_default_location = 1;",
    ]) {
      expect(scan(`valor: ${text}`), text).toEqual([]);
    }
  });

  it("chave privada: só com o conteúdo, não o cabeçalho citado no código", () => {
    const header = join("-----BEGIN ", "RSA PRIVATE KEY-----");
    const found = findSecrets(lines("id_rsa", header, base64(48), base64(48)));
    expect(found).toEqual([
      expect.objectContaining({ severity: "critical", file: "id_rsa", line: 1 }),
    ]);
    expect(found[0]!.message).toContain("chave privada");
    // Numa linha só, como em JSON ou .env.
    expect(severities(`KEY="${header}\\n${base64(48)}"`)).toEqual(["critical"]);
    expect(scan(`if (text.includes("${header}")) return;`)).toEqual([]);
    const otherFile = [...lines("a.ts", header), ...lines("b.ts", base64(48))];
    expect(findSecrets(otherFile)).toEqual([]);
  });

  it("padrão genérico vira possível segredo, que não reprova sozinho", () => {
    const value = `Xk9${hex(8)}`;
    for (const text of [
      `const password = "${value}";`,
      `DB_PASSWORD: '${value}'`,
      `"client_secret": "${value}"`,
      `apiKey="${value}"`,
      `url = postgres://app:${value}@db.acme.com/app`,
      [join("ey", "J", hex(10)), join("ey", "J", hex(20)), hex(20)].join("."),
    ]) {
      const found = scan(text);
      expect(found, text).toHaveLength(1);
      expect(found[0]).toMatchObject({
        severity: "major",
        message: expect.stringMatching(/^Possível segredo no commit aaaaaaa \(.+\): confira\.$/),
      });
      expect(JSON.stringify(found)).not.toContain(value);
    }
  });

  it("marcador, referência e valor sem cara de segredo não acusam", () => {
    for (const text of [
      'password = "changeme123"',
      'password: "<sua-senha-1>"',
      "password: '${DB_PASSWORD_1}'",
      'token: "{{ vault.token1 }}"',
      'secret = "your-secret-key-1"',
      "const token = await getToken(user1);",
      'label: { password: "Senha de acesso" }',
      'token: "accessToken"',
      "postgres://postgres:postgres@localhost:5432/app",
      "postgres://user:${PASSWORD}@db.acme.com/app",
      "token_count = '12345678'",
    ]) {
      expect(scan(text), text).toEqual([]);
    }
  });

  it(".env sem aspas também conta; o arquivo de exemplo, não", () => {
    const text = `DB_PASSWORD=Xk9${hex(8)}`;
    expect(severities(text, "apps/api/.env")).toEqual(["major"]);
    expect(severities(text, ".env.production")).toEqual(["major"]);
    expect(scan(text, ".env.example")).toEqual([]);
    expect(scan(text, "src/config.ts")).toEqual([]);
  });

  it("gitleaks:allow na linha é exceção; um achado por linha, o mais grave", () => {
    const value = CERTAIN[2]![1];
    expect(scan(`const t = "${value}"; // gitleaks:allow`)).toEqual([]);
    expect(severities(`const token = "${value}";`)).toEqual(["critical"]);
  });

  it("linha enorme (minificada) não trava", () => {
    const started = Date.now();
    scan(`${"a".repeat(2_000_000)} ${"token".repeat(200_000)} ${"://a:".repeat(200_000)}`);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
