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
});
