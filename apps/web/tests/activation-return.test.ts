import { describe, expect, it } from "vitest";
import { activationPath, activationCodeFromUrl } from "../lib/activation-return";

// Quem abre o endereço do /issue-pilot:login sem sessão precisa voltar à tela de ativação, com o código,
// depois do login (feature 007). Só o código (validado) viaja: nunca um caminho livre de retorno.
describe("volta do login para a ativação do CLI", () => {
  it("reconhece o código no endereço da tela de ativação", () => {
    expect(activationCodeFromUrl("https://app.exemplo.test/cli/ativar?code=ABCD-2345")).toBe(
      "ABCD-2345",
    );
    expect(activationCodeFromUrl("https://app.exemplo.test/cli/ativar?code=abcd2345")).toBe(
      "ABCD-2345",
    );
  });

  it("ignora outras telas, endereço inválido e código fora do formato", () => {
    for (const url of [
      null,
      "",
      "nao-e-url",
      "https://app.exemplo.test/cli/ativar",
      "https://app.exemplo.test/regras?code=ABCD-2345",
      "https://app.exemplo.test/cli/ativar?code=//evil.test",
      "https://app.exemplo.test/cli/ativar?code=ABC",
    ]) {
      expect(activationCodeFromUrl(url)).toBeNull();
    }
  });

  it("monta o caminho de volta só a partir de um código válido", () => {
    expect(activationPath("abcd-2345")).toBe("/cli/ativar?code=ABCD-2345");
    for (const code of [undefined, "", "//evil.test", "ABCD-2345&x=1", "../login"]) {
      expect(activationPath(code)).toBeNull();
    }
  });
});
