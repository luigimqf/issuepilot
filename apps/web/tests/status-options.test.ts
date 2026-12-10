import { describe, expect, it } from "vitest";
import { statusOptions } from "../app/(console)/mapeamento-de-status/status-options";

describe("opções de status do mapeamento", () => {
  it("status de um só projeto do Jira mostra a chave do projeto; o do site, só o nome", () => {
    expect(
      statusOptions(
        [
          { id: "3", name: "Em andamento" },
          { id: "10004", name: "Concluído", projectKey: "SAM1", projectName: "Billing" },
          { id: "10005", name: "Concluído", projectKey: "KAN", projectName: "IssuePilot" },
          { id: "x" },
          { name: "sem id" },
        ],
        { externalStatus: null, externalStatusName: null },
      ),
    ).toEqual([
      { id: "3", name: "Em andamento", label: "Em andamento" },
      { id: "10004", name: "Concluído", label: "Concluído (projeto SAM1)" },
      { id: "10005", name: "Concluído", label: "Concluído (projeto KAN)" },
    ]);
  });

  it("o status salvo continua visível mesmo se o Jira não o listar", () => {
    expect(
      statusOptions([{ id: "3", name: "Em andamento" }], {
        externalStatus: "99",
        externalStatusName: "Antigo",
      }),
    ).toEqual([
      { id: "3", name: "Em andamento", label: "Em andamento" },
      { id: "99", name: "Antigo", label: "Antigo" },
    ]);
    expect(statusOptions([], { externalStatus: "99", externalStatusName: null })).toEqual([
      { id: "99", name: "99", label: "99" },
    ]);
  });
});
