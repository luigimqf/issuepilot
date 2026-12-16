// O que a página (servidor) e a tela (cliente) de Minha conta compartilham. Sem "use client": constantes de um
// módulo de cliente chegam ao servidor como referência.
import {
  accountLinkResultSchema,
  LINKED_ACCOUNT_MESSAGES,
  type AccountLinkResult,
  type LinkedAccount,
} from "@issue-pilot/contracts";

type SearchParams = Record<string, string | string[] | undefined>;

/** `?resultado=` da volta do fornecedor; valor desconhecido é ignorado. */
export function parseLinkResult(params: SearchParams): AccountLinkResult | null {
  const result = accountLinkResultSchema.safeParse(params.resultado);
  return result.success ? result.data : null;
}

export function linkedLabel(account: LinkedAccount): string {
  if (!account.linked) return LINKED_ACCOUNT_MESSAGES.notLinked;
  return account.accountName === null
    ? LINKED_ACCOUNT_MESSAGES.linkedWithoutName
    : LINKED_ACCOUNT_MESSAGES.linkedTo(account.accountName);
}
