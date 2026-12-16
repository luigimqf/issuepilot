import { LINKED_ACCOUNT_MESSAGES, type LinkedAccount } from "@issue-pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  linkedLabel,
  loadLinkedAccounts,
  parseLinkResult,
  type AccountsFetcher,
} from "../app/(console)/minha-conta/account-options";
import { FIRST_STEP_LINKS } from "../app/(console)/inicio/first-steps-options";
import { MENU } from "../lib/menu";

const account = (overrides: Partial<LinkedAccount> = {}): LinkedAccount => ({
  provider: "jira",
  linked: true,
  accountName: "Ana Ribeiro",
  available: true,
  ...overrides,
});

describe("Minha conta (feature 016)", () => {
  it("`?resultado=` só aceita os valores do contrato", () => {
    expect(parseLinkResult({ resultado: "em_uso" })).toBe("em_uso");
    expect(parseLinkResult({ resultado: "conectado" })).toBeNull();
    expect(parseLinkResult({ resultado: ["erro", "erro"] })).toBeNull();
    expect(parseLinkResult({})).toBeNull();
  });

  it("carga da tela: a lista da API ou nulo quando a chamada falha (a tela mostra o aviso)", async () => {
    const list = [account()];
    const ok = (async () => ({ ok: true, status: 200, data: { data: list } })) as AccountsFetcher;
    const failing = (async () => ({
      ok: false,
      status: 500,
      error: { code: "INTERNAL_ERROR", message: "Erro inesperado." },
    })) as AccountsFetcher;
    expect(await loadLinkedAccounts(ok)).toEqual(list);
    expect(await loadLinkedAccounts(failing)).toBeNull();
  });

  it("situação da conta: com nome, vínculo antigo sem nome e sem conta", () => {
    expect(linkedLabel(account())).toBe("Vinculada a Ana Ribeiro");
    expect(linkedLabel(account({ accountName: null }))).toBe("Vinculada");
    expect(linkedLabel(account({ linked: false, accountName: null }))).toBe(
      LINKED_ACCOUNT_MESSAGES.notLinked,
    );
  });

  it("cada botão dos primeiros passos abre uma tela do menu, com o nome dela", () => {
    for (const link of Object.values(FIRST_STEP_LINKS)) {
      if (link === null) continue;
      const item = MENU.find((entry) => entry.href === link.href);
      expect(link.label).toBe(`Abrir ${item?.label}`);
    }
  });
});
