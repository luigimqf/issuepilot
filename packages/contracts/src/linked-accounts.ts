import { z } from "zod";

// Contas externas do próprio usuário (feature 016, ADR-0016), espelhando contracts/openapi.yaml. Os textos são
// os da tabela "Textos da interface" da spec (um teste confere).

export const LINKED_ACCOUNT_PROVIDERS = ["jira"] as const;
export const linkedAccountProviderSchema = z.enum(LINKED_ACCOUNT_PROVIDERS);
export type LinkedAccountProvider = z.infer<typeof linkedAccountProviderSchema>;

export const linkedAccountSchema = z.object({
  provider: linkedAccountProviderSchema,
  linked: z.boolean(),
  /** Nome da conta no fornecedor; nulo sem vínculo ou em vínculo anterior à feature 016. */
  accountName: z.string().nullable(),
  /** O fornecedor está conectado ao tenant (dá para vincular). */
  available: z.boolean(),
});
export type LinkedAccount = z.infer<typeof linkedAccountSchema>;

export const linkedAccountListSchema = z.object({ data: z.array(linkedAccountSchema) });

export const accountLinkStartSchema = z.object({ authorizeUrl: z.url(), stateBinding: z.string() });
export type AccountLinkStart = z.infer<typeof accountLinkStartSchema>;

/** Resultado que a volta do fornecedor leva a `/minha-conta?resultado=`. */
export const ACCOUNT_LINK_RESULTS = [
  "vinculada",
  "cancelado",
  "outro_site",
  "em_uso",
  "erro",
] as const;
export const accountLinkResultSchema = z.enum(ACCOUNT_LINK_RESULTS);
export type AccountLinkResult = z.infer<typeof accountLinkResultSchema>;

/** Motivo gravado em `user.issue_tracker_account_unlinked`. */
export const ACCOUNT_UNLINK_REASONS = ["self", "replaced", "user_deactivated"] as const;
export type AccountUnlinkReason = (typeof ACCOUNT_UNLINK_REASONS)[number];

export const LINKED_ACCOUNT_MESSAGES = {
  lead: "As contas que o Issue-Pilot usa para achar o seu trabalho. Só você pode vincular ou desvincular as suas.",
  notLinked:
    "Nenhuma conta do Jira vinculada. Sem ela, suas tarefas não aparecem no /issue-pilot:list.",
  link: "Vincular conta do Jira",
  linkHelp:
    "Você entra na Atlassian com a conta do trabalho. O Issue-Pilot lê só o id e o nome da conta, e não guarda o acesso.",
  linkedTo: (name: string) => `Vinculada a ${name}`,
  /** Vínculo anterior à feature 016, até a próxima leitura do tracker. */
  linkedWithoutName: "Vinculada",
  replace: "Trocar conta",
  unlink: "Desvincular",
  confirmUnlinkTitle: "Desvincular a conta do Jira?",
  confirmUnlinkText:
    "As tarefas novas atribuídas a você no Jira deixam de aparecer no /issue-pilot:list até você vincular de novo. Você continua responsável pelas que já estão no Issue-Pilot.",
  unlinked: "Conta do Jira desvinculada.",
  unlinkFailed: "Não foi possível desvincular a conta do Jira. Tente de novo.",
  /** A tela mostra o aviso no lugar da lista, e não a página de erro do Next. */
  loadFailed: "Não foi possível carregar as contas vinculadas. Recarregue a página.",
  trackerNotConnected:
    "O Jira ainda não está conectado. Um Admin precisa conectá-lo em Integrações.",
  results: {
    vinculada: "Conta do Jira vinculada.",
    cancelado: "Vínculo cancelado. Nada foi alterado.",
    outro_site:
      "Esta conta não faz parte do Jira conectado à empresa. Entre na Atlassian com a conta que você usa no trabalho.",
    em_uso: "Esta conta do Jira já está vinculada a outro usuário.",
    erro: "Não foi possível vincular a conta do Jira. Tente de novo.",
  } satisfies Record<AccountLinkResult, string>,
} as const;
