import { describe, expect, it } from "vitest";
import { redactSecrets, SECRET_PLACEHOLDER } from "../src/index.js";

describe("redactSecrets (varredura antes de qualquer chamada ao modelo)", () => {
  it("texto comum fica intacto", () => {
    const text = "Nunca registrar dados pessoais em logs. Tokens de sessão expiram em 15 minutos.";
    expect(redactSecrets(text)).toEqual({ text, redactions: 0 });
  });

  it.each([
    ["chave da Anthropic", "use sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 no header"],
    ["chave de acesso da AWS", "credencial AKIAIOSFODNN7EXAMPLE do bucket"],
    ["token do GitHub", "clone com ghp_0123456789abcdefghijklmnopqrstuvwxyzAB"],
    // Montado em partes: o valor é falso, mas o scanner de segredos do GitHub reconhece o formato.
    ["token do Slack", `webhook ${["xoxb", "123456789012", "abcdefghijklmnop"].join("-")}`],
    [
      "JWT",
      "Authorization: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    ],
    ["senha em atribuição", "defina password=SuperSecreta123! no ambiente"],
    ["api key em atribuição", 'api_key: "9f8e7d6c5b4a39281706f5e4d3c2b1a0"'],
    ["senha em URL de conexão", "postgres://app:s3nh4-forte@db.interno:5432/app"],
  ])("troca %s pelo marcador", (_label, text) => {
    const result = redactSecrets(text);
    expect(result.redactions).toBeGreaterThan(0);
    expect(result.text).toContain(SECRET_PLACEHOLDER);
  });

  it("não deixa o segredo no texto", () => {
    const secret = "ghp_0123456789abcdefghijklmnopqrstuvwxyzAB";
    expect(redactSecrets(`token ${secret} aqui`).text).toBe(`token ${SECRET_PLACEHOLDER} aqui`);
  });

  it("troca o bloco PEM inteiro", () => {
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEAx0123456789abcdefghijklmnopqrstuvwxyz",
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnop==",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const result = redactSecrets(`Chave do serviço:\n${pem}\nNão commitar.`);
    expect(result.text).toBe(`Chave do serviço:\n${SECRET_PLACEHOLDER}\nNão commitar.`);
    expect(result.redactions).toBe(1);
  });

  it("conta cada segredo", () => {
    const text = "AKIAIOSFODNN7EXAMPLE e ghp_0123456789abcdefghijklmnopqrstuvwxyzAB";
    expect(redactSecrets(text).redactions).toBe(2);
  });

  it("a palavra 'senha' ou 'token' sem valor não é segredo", () => {
    const text = "A senha deve ter 12 caracteres; o token: expira em 1 hora.";
    expect(redactSecrets(text).redactions).toBe(0);
  });
});
