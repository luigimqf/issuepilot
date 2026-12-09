// O filtro de erros nunca loga a mensagem de erros inesperados (a do Drizzle traz os parâmetros da consulta).
import { HttpStatus, Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorFilter } from "../src/common/errors/error.filter.js";

function host() {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  return {
    status,
    json,
    host: { switchToHttp: () => ({ getResponse: () => ({ status }) }) } as never,
  };
}

afterEach(() => vi.restoreAllMocks());

describe("ErrorFilter", () => {
  it("erro inesperado: 500 INTERNAL_ERROR e log sem dados pessoais", () => {
    const logged: string[] = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    const error = new Error("Failed query: insert into users ... params: 0190,ana@acme.com,Ana");
    Object.assign(error, { cause: { code: "23505" } });
    const h = host();
    new ErrorFilter().catch(error, h.host);

    expect(h.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(h.json).toHaveBeenCalledWith({
      code: "INTERNAL_ERROR",
      message: "Erro inesperado. Tente de novo em instantes.",
    });
    expect(logged.join("\n")).toContain("23505");
    expect(logged.join("\n")).not.toContain("ana@acme.com");
  });

  it("CONFIG_INCOMPLETE: 422 com os itens bloqueantes no corpo (feature 008)", async () => {
    const { ApiError } = await import("../src/common/errors/api-error.js");
    const check = {
      key: "claude_md.present",
      group: "claude_md" as const,
      title: "CLAUDE.md presente",
      status: "missing" as const,
      blocking: true,
      priority: 130,
      message: "O repositório acme/legacy não tem CLAUDE.md na raiz do branch padrão.",
      nextStep: "Crie o CLAUDE.md.",
      resolveUrl: "https://app.test/projetos",
      repositoryId: null,
      repositoryFullName: "acme/legacy",
    };
    const h = host();
    new ErrorFilter().catch(ApiError.configIncomplete([check]), h.host);
    expect(h.status).toHaveBeenCalledWith(422);
    expect(h.json).toHaveBeenCalledWith({
      code: "CONFIG_INCOMPLETE",
      message:
        "Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver.",
      checks: [check],
    });
  });
});
