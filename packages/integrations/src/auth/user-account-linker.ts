// Vínculo da conta externa do próprio usuário (feature 016, ADR-0016). O login no fornecedor prova a posse; o
// token do usuário serve só para ler quem ele é e é descartado pelo adapter: nunca sai daqui.

export interface ExternalAccount {
  accountId: string;
  displayName: string;
}

export interface UserAccountLinker {
  /** Autorização só para ler a identidade. O `state` é criado e conferido pela API. */
  authorizationUrl(state: string): string;
  /** Troca o `code` e devolve a conta que autorizou; `IntegrationError` se não foi possível saber quem é. */
  identify(code: string): Promise<ExternalAccount>;
}
